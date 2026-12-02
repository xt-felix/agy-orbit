#import "ServerManager.h"
#import <arpa/inet.h>
#import <netinet/in.h>
#import <signal.h>
#import <sys/socket.h>
#import <unistd.h>

@implementation AgyLiveServerStatus
@end

@interface AgyServerManager ()
@property (nonatomic, strong, nullable) NSTask *task;
@property (nonatomic, strong) dispatch_queue_t queue;
@property (nonatomic, strong, nullable) NSFileHandle *logHandle;
@property (nonatomic, assign) BOOL stopping;
@property (nonatomic, assign, readwrite) NSInteger port;
@property (nonatomic, copy, readwrite) NSString *authToken;
@property (nonatomic, strong, readwrite, nullable) NSURL *baseURL;
@property (nonatomic, strong, readwrite) NSURL *logFileURL;
@end

@implementation AgyServerManager

- (instancetype)init {
    self = [super init];
    if (self) {
        _queue = dispatch_queue_create("com.orbit.desktop.server", DISPATCH_QUEUE_SERIAL);
        _port = 3798;
        _authToken = @"";

        NSURL *logsDir = [[NSFileManager defaultManager].homeDirectoryForCurrentUser
            URLByAppendingPathComponent:@"Library/Logs/Orbit"
                            isDirectory:YES];
        [[NSFileManager defaultManager] createDirectoryAtURL:logsDir
                                 withIntermediateDirectories:YES
                                                  attributes:nil
                                                       error:nil];
        _logFileURL = [logsDir URLByAppendingPathComponent:@"server.log"];
    }
    return self;
}

- (void)start {
    __weak typeof(self) weakSelf = self;
    dispatch_async(self.queue, ^{
        [weakSelf startSync];
    });
}

- (void)stop {
    self.stopping = YES;
    NSTask *t = self.task;
    if (t && t.isRunning) {
        [t terminate];
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:2.5];
        while (t.isRunning && [[NSDate date] compare:deadline] == NSOrderedAscending) {
            [NSThread sleepForTimeInterval:0.05];
        }
        if (t.isRunning) {
            kill(t.processIdentifier, SIGKILL);
        }
    }
    self.task = nil;
    [self.logHandle closeFile];
    self.logHandle = nil;
}

- (void)appendLog:(NSString *)line {
    NSData *data = [[line stringByAppendingString:@"\n"] dataUsingEncoding:NSUTF8StringEncoding];
    if (data && self.logHandle) {
        @try {
            [self.logHandle writeData:data];
        } @catch (__unused NSException *ex) {
        }
    }
}

- (void)startSync {
    self.stopping = NO;

    if (self.task && self.task.isRunning) {
        [self.task terminate];
        self.task = nil;
    }

    NSString *envPath = [self resolveUserPath];
    NSString *nodePath = [self findNodeBinaryInPath:envPath];
    if (!nodePath) {
        NSString *msg = @"未找到可用的 Node.js (>= 22)。请先通过 Homebrew 或 nvm 安装 Node.js 后重试。";
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self.onError) self.onError(msg);
        });
        return;
    }

    NSString *serverEntry = nil;
    NSString *webDist = nil;
    if (![self resolveRuntimeServerEntry:&serverEntry webDist:&webDist]) {
        NSString *msg = @"应用内置后端运行目录缺失，请重新运行 pnpm install:mac 构建应用。";
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self.onError) self.onError(msg);
        });
        return;
    }

    NSInteger chosenPort = [self pickAvailablePortStartingAt:3798];
    self.port = chosenPort;
    NSURL *url = [NSURL URLWithString:[NSString stringWithFormat:@"http://127.0.0.1:%ld", (long)chosenPort]];
    self.baseURL = url;

    [[NSFileManager defaultManager] createFileAtPath:self.logFileURL.path contents:nil attributes:nil];
    self.logHandle = [NSFileHandle fileHandleForWritingAtPath:self.logFileURL.path];
    [self appendLog:[NSString stringWithFormat:@"=== Orbit Desktop starting on 127.0.0.1:%ld ===", (long)chosenPort]];
    [self appendLog:[NSString stringWithFormat:@"node=%@", nodePath]];
    [self appendLog:[NSString stringWithFormat:@"server=%@", serverEntry]];
    [self appendLog:[NSString stringWithFormat:@"webDist=%@", webDist]];

    NSTask *proc = [[NSTask alloc] init];
    proc.executableURL = [NSURL fileURLWithPath:nodePath];
    proc.arguments = @[@"--no-warnings=ExperimentalWarning", serverEntry];
    proc.currentDirectoryURL = [[NSURL fileURLWithPath:serverEntry] URLByDeletingLastPathComponent];

    NSMutableDictionary<NSString *, NSString *> *env = [[NSProcessInfo processInfo].environment mutableCopy];
    env[@"PATH"] = envPath;
    env[@"AGY_CLIENT_PORT"] = [NSString stringWithFormat:@"%ld", (long)chosenPort];
    env[@"AGY_CLIENT_WEB_DIST"] = webDist;
    if (!env[@"AGY_CLIENT_CWD"]) {
        env[@"AGY_CLIENT_CWD"] = [[NSFileManager defaultManager].homeDirectoryForCurrentUser
            URLByAppendingPathComponent:@"Desktop"].path;
    }
    proc.environment = env;

    NSPipe *pipe = [NSPipe pipe];
    proc.standardOutput = pipe;
    proc.standardError = pipe;

    __weak typeof(self) weakSelf = self;
    pipe.fileHandleForReading.readabilityHandler = ^(NSFileHandle *handle) {
        NSData *data = [handle availableData];
        if (data.length == 0) return;
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf || !strongSelf.logHandle) return;
        @try {
            [strongSelf.logHandle writeData:data];
        } @catch (__unused NSException *ex) {
        }
    };

    proc.terminationHandler = ^(NSTask *terminated) {
        pipe.fileHandleForReading.readabilityHandler = nil;
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf || strongSelf.stopping) return;
        [strongSelf appendLog:[NSString stringWithFormat:@"Server exited unexpectedly (status=%d)", terminated.terminationStatus]];
    };

    NSError *launchErr = nil;
    if (![proc launchAndReturnError:&launchErr]) {
        NSString *msg = [NSString stringWithFormat:@"启动内置服务失败：%@", launchErr.localizedDescription ?: @"unknown error"];
        [self appendLog:msg];
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self.onError) self.onError(msg);
        });
        return;
    }
    self.task = proc;

    if ([self waitForBootstrapAtURL:url timeout:18.0]) {
        [self appendLog:[NSString stringWithFormat:@"Server bootstrap ready at %@", url.absoluteString]];
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self.onReady) self.onReady(url);
        });
    } else {
        NSString *msg = @"本地服务在 18 秒内未能就绪，请点击「打开运行日志」查看原因。";
        [self appendLog:msg];
        dispatch_async(dispatch_get_main_queue(), ^{
            if (self.onError) self.onError(msg);
        });
    }
}

- (BOOL)resolveRuntimeServerEntry:(NSString **)outServer webDist:(NSString **)outWeb {
    NSFileManager *fm = [NSFileManager defaultManager];

    // 1. Self-contained runtime inside Antigravity.app/Contents/Resources/runtime
    NSString *resPath = [NSBundle mainBundle].resourcePath;
    if (resPath) {
        NSString *runtimeDir = [resPath stringByAppendingPathComponent:@"runtime"];
        NSString *serverEntry = [runtimeDir stringByAppendingPathComponent:@"server/dist/index.js"];
        NSString *webDist = [runtimeDir stringByAppendingPathComponent:@"web"];
        if ([fm fileExistsAtPath:serverEntry] && [fm fileExistsAtPath:webDist]) {
            *outServer = serverEntry;
            *outWeb = webDist;
            return YES;
        }
    }

    // 2. Developer fallback via env var
    NSString *devRoot = [NSProcessInfo processInfo].environment[@"AGY_DESKTOP_PROJECT_ROOT"];
    if (devRoot.length > 0) {
        NSString *serverEntry = [devRoot stringByAppendingPathComponent:@"packages/server/dist/index.js"];
        NSString *webDist = [devRoot stringByAppendingPathComponent:@"packages/web/dist"];
        if ([fm fileExistsAtPath:serverEntry] && [fm fileExistsAtPath:webDist]) {
            *outServer = serverEntry;
            *outWeb = webDist;
            return YES;
        }
    }
    return NO;
}

- (NSString *)resolveUserPath {
    NSMutableArray<NSString *> *parts = [NSMutableArray array];
    NSString *home = [NSFileManager defaultManager].homeDirectoryForCurrentUser.path;

    // Probe login shell PATH with a strict timeout so Homebrew/nvm/agy/rg/code are always resolved
    NSTask *shell = [[NSTask alloc] init];
    shell.executableURL = [NSURL fileURLWithPath:@"/bin/zsh"];
    shell.arguments = @[@"-lc", @"printf '%s' \"$PATH\""];
    NSPipe *outPipe = [NSPipe pipe];
    shell.standardOutput = outPipe;
    shell.standardError = [NSFileHandle fileHandleWithNullDevice];
    if ([shell launchAndReturnError:nil]) {
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:2.5];
        while (shell.isRunning && [[NSDate date] compare:deadline] == NSOrderedAscending) {
            [NSThread sleepForTimeInterval:0.03];
        }
        if (shell.isRunning) {
            [shell terminate];
        } else {
            NSData *data = [outPipe.fileHandleForReading readDataToEndOfFile];
            NSString *shellPath = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
            if (shellPath.length > 0) {
                [parts addObjectsFromArray:[shellPath componentsSeparatedByString:@":"]];
            }
        }
    }

    // Discover nvm & fnm node installs (newest first)
    NSFileManager *fm = [NSFileManager defaultManager];
    NSString *nvmDir = [home stringByAppendingPathComponent:@".nvm/versions/node"];
    NSArray<NSString *> *nvmVersions = [[fm contentsOfDirectoryAtPath:nvmDir error:nil]
        sortedArrayUsingComparator:^NSComparisonResult(NSString *a, NSString *b) {
            return [b compare:a options:NSNumericSearch];
        }];
    for (NSString *v in nvmVersions) {
        [parts addObject:[NSString stringWithFormat:@"%@/%@/bin", nvmDir, v]];
    }

    NSString *fnmDir = [home stringByAppendingPathComponent:@".fnm/node-versions"];
    NSArray<NSString *> *fnmVersions = [[fm contentsOfDirectoryAtPath:fnmDir error:nil]
        sortedArrayUsingComparator:^NSComparisonResult(NSString *a, NSString *b) {
            return [b compare:a options:NSNumericSearch];
        }];
    for (NSString *v in fnmVersions) {
        [parts addObject:[NSString stringWithFormat:@"%@/%@/installation/bin", fnmDir, v]];
    }

    [parts addObjectsFromArray:@[
        [home stringByAppendingPathComponent:@".local/bin"],
        [home stringByAppendingPathComponent:@".volta/bin"],
        [home stringByAppendingPathComponent:@".bun/bin"],
        [home stringByAppendingPathComponent:@"Library/pnpm"],
        [home stringByAppendingPathComponent:@".cargo/bin"],
        [home stringByAppendingPathComponent:@"bin"],
        @"/opt/homebrew/bin",
        @"/opt/homebrew/sbin",
        @"/usr/local/bin",
        @"/usr/bin",
        @"/bin",
        @"/usr/sbin",
        @"/sbin",
    ]];

    NSMutableSet<NSString *> *seen = [NSMutableSet set];
    NSMutableArray<NSString *> *unique = [NSMutableArray array];
    for (NSString *p in parts) {
        if (p.length > 0 && ![seen containsObject:p]) {
            [seen addObject:p];
            [unique addObject:p];
        }
    }
    return [unique componentsJoinedByString:@":"];
}

- (nullable NSString *)findNodeBinaryInPath:(NSString *)envPath {
    NSFileManager *fm = [NSFileManager defaultManager];
    NSString *fallback = nil;

    for (NSString *dir in [envPath componentsSeparatedByString:@":"]) {
        NSString *candidate = [dir stringByAppendingPathComponent:@"node"];
        if (![fm isExecutableFileAtPath:candidate]) continue;
        if (!fallback) fallback = candidate;
        if ([self nodeMajorVersionAtPath:candidate] >= 22) {
            return candidate;
        }
    }
    return fallback;
}

- (NSInteger)nodeMajorVersionAtPath:(NSString *)nodePath {
    NSTask *p = [[NSTask alloc] init];
    p.executableURL = [NSURL fileURLWithPath:nodePath];
    p.arguments = @[@"-v"];
    NSPipe *pipe = [NSPipe pipe];
    p.standardOutput = pipe;
    p.standardError = [NSFileHandle fileHandleWithNullDevice];
    if (![p launchAndReturnError:nil]) return 0;
    [p waitUntilExit];
    NSData *data = [pipe.fileHandleForReading readDataToEndOfFile];
    NSString *raw = [[[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]
        stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
    if ([raw hasPrefix:@"v"]) raw = [raw substringFromIndex:1];
    return [[raw componentsSeparatedByString:@"."].firstObject integerValue];
}

- (BOOL)canBindLoopbackPort:(uint16_t)port {
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return NO;
    int reuse = 1;
    setsockopt(sock, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_len = sizeof(addr);
    addr.sin_family = AF_INET;
    addr.sin_port = htons(port);
    addr.sin_addr.s_addr = inet_addr("127.0.0.1");
    int res = bind(sock, (struct sockaddr *)&addr, sizeof(addr));
    close(sock);
    return res == 0;
}

- (NSInteger)pickAvailablePortStartingAt:(NSInteger)startPort {
    for (NSInteger p = startPort; p < startPort + 25; p++) {
        if ([self canBindLoopbackPort:(uint16_t)p]) {
            return p;
        }
    }
    int sock = socket(AF_INET, SOCK_STREAM, 0);
    if (sock < 0) return startPort;
    struct sockaddr_in addr;
    memset(&addr, 0, sizeof(addr));
    addr.sin_len = sizeof(addr);
    addr.sin_family = AF_INET;
    addr.sin_port = 0;
    addr.sin_addr.s_addr = inet_addr("127.0.0.1");
    NSInteger result = startPort;
    if (bind(sock, (struct sockaddr *)&addr, sizeof(addr)) == 0) {
        socklen_t len = sizeof(addr);
        if (getsockname(sock, (struct sockaddr *)&addr, &len) == 0) {
            result = ntohs(addr.sin_port);
        }
    }
    close(sock);
    return result;
}

- (BOOL)waitForBootstrapAtURL:(NSURL *)baseURL timeout:(NSTimeInterval)timeout {
    NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:timeout];
    NSURL *endpoint = [baseURL URLByAppendingPathComponent:@"api/bootstrap"];
    NSURLSessionConfiguration *cfg = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    cfg.timeoutIntervalForRequest = 1.5;
    NSURLSession *session = [NSURLSession sessionWithConfiguration:cfg];

    while ([[NSDate date] compare:deadline] == NSOrderedAscending && !self.stopping) {
        if (self.task && !self.task.isRunning) {
            return NO;
        }
        dispatch_semaphore_t sema = dispatch_semaphore_create(0);
        __block BOOL ok = NO;
        NSURLSessionDataTask *dt = [session dataTaskWithURL:endpoint completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
            NSHTTPURLResponse *http = (NSHTTPURLResponse *)resp;
            if (!err && http.statusCode == 200 && data) {
                NSDictionary *json = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                if ([json isKindOfClass:[NSDictionary class]] && [json[@"token"] isKindOfClass:[NSString class]]) {
                    self.authToken = json[@"token"];
                    ok = YES;
                }
            }
            dispatch_semaphore_signal(sema);
        }];
        [dt resume];
        dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(2.0 * NSEC_PER_SEC)));
        if (ok) {
            [session invalidateAndCancel];
            return YES;
        }
        [NSThread sleepForTimeInterval:0.15];
    }
    [session invalidateAndCancel];
    return NO;
}

- (void)fetchLiveStatusWithCompletion:(void (^)(AgyLiveServerStatus * _Nullable))completion {
    if (!self.baseURL || self.authToken.length == 0) {
        completion(nil);
        return;
    }

    NSMutableURLRequest *statusReq = [NSMutableURLRequest requestWithURL:[self.baseURL URLByAppendingPathComponent:@"api/status"]];
    [statusReq setValue:self.authToken forHTTPHeaderField:@"x-agy-token"];
    statusReq.timeoutInterval = 2.0;

    NSMutableURLRequest *sessReq = [NSMutableURLRequest requestWithURL:[self.baseURL URLByAppendingPathComponent:@"api/sessions"]];
    [sessReq setValue:self.authToken forHTTPHeaderField:@"x-agy-token"];
    sessReq.timeoutInterval = 2.0;

    dispatch_group_t group = dispatch_group_create();
    __block BOOL gotStatus = NO;
    __block BOOL connected = NO;
    __block BOOL authenticated = NO;
    __block NSString *profileName = nil;
    __block NSInteger activeCount = 0;
    __block NSInteger runningCount = 0;

    dispatch_group_enter(group);
    [[[NSURLSession sharedSession] dataTaskWithRequest:statusReq completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
        NSHTTPURLResponse *http = (NSHTTPURLResponse *)resp;
        if (!err && http.statusCode == 200 && data) {
            NSDictionary *root = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            NSDictionary *st = [root isKindOfClass:[NSDictionary class]] ? root[@"status"] : nil;
            if ([st isKindOfClass:[NSDictionary class]]) {
                gotStatus = YES;
                connected = [st[@"connected"] boolValue];
                authenticated = [st[@"authenticated"] boolValue];
                NSDictionary *prof = st[@"activeProfile"];
                if ([prof isKindOfClass:[NSDictionary class]] && [prof[@"name"] isKindOfClass:[NSString class]]) {
                    profileName = prof[@"name"];
                }
            }
        }
        dispatch_group_leave(group);
    }] resume];

    dispatch_group_enter(group);
    [[[NSURLSession sharedSession] dataTaskWithRequest:sessReq completionHandler:^(NSData *data, NSURLResponse *resp, NSError *err) {
        NSHTTPURLResponse *http = (NSHTTPURLResponse *)resp;
        if (!err && http.statusCode == 200 && data) {
            NSDictionary *root = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            NSArray *sessions = [root isKindOfClass:[NSDictionary class]] ? root[@"sessions"] : nil;
            if ([sessions isKindOfClass:[NSArray class]]) {
                for (NSDictionary *s in sessions) {
                    if (![s isKindOfClass:[NSDictionary class]]) continue;
                    if ([s[@"isLoaded"] boolValue]) activeCount++;
                    if ([s[@"isRunning"] boolValue]) runningCount++;
                }
            }
        }
        dispatch_group_leave(group);
    }] resume];

    dispatch_group_notify(group, dispatch_get_main_queue(), ^{
        if (!gotStatus) {
            completion(nil);
            return;
        }
        AgyLiveServerStatus *res = [[AgyLiveServerStatus alloc] init];
        res.connected = connected;
        res.authenticated = authenticated;
        res.activeSessions = activeCount;
        res.runningSessions = runningCount;
        res.profileName = profileName;
        completion(res);
    });
}

- (void)restartAcpWithCompletion:(void (^)(BOOL))completion {
    if (!self.baseURL || self.authToken.length == 0) {
        if (completion) completion(NO);
        return;
    }
    NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:[self.baseURL URLByAppendingPathComponent:@"api/acp/restart"]];
    req.HTTPMethod = @"POST";
    [req setValue:self.authToken forHTTPHeaderField:@"x-agy-token"];
    [req setValue:@"application/json" forHTTPHeaderField:@"Content-Type"];
    req.HTTPBody = [@"{}" dataUsingEncoding:NSUTF8StringEncoding];
    [[[NSURLSession sharedSession] dataTaskWithRequest:req completionHandler:^(NSData * _Nullable data, NSURLResponse * _Nullable resp, NSError * _Nullable err) {
        BOOL ok = (!err && ((NSHTTPURLResponse *)resp).statusCode == 200);
        if (completion) {
            dispatch_async(dispatch_get_main_queue(), ^{
                completion(ok);
            });
        }
    }] resume];
}

@end
