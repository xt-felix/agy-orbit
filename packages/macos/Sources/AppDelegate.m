#import "AppDelegate.h"
#import "BrowserWindowController.h"
#import "ServerManager.h"
#import <math.h>
#import <signal.h>

@interface AgyAppDelegate ()
@property (nonatomic, strong) AgyServerManager *serverManager;
@property (nonatomic, strong) NSMutableArray<AgyBrowserWindowController *> *windows;
@property (nonatomic, strong, nullable) NSURL *serverReadyURL;
@property (nonatomic, strong) NSMutableArray<NSString *> *pendingOpenFolders;

@property (nonatomic, strong, nullable) NSStatusItem *statusItem;
@property (nonatomic, strong, nullable) NSMenu *statusMenu;
@property (nonatomic, strong, nullable) NSMenuItem *trayStatusLineItem;
@property (nonatomic, strong, nullable) NSMenuItem *trayProfileLineItem;
@property (nonatomic, strong, nullable) NSTimer *statusPollTimer;
@property (nonatomic, strong, nullable) dispatch_source_t termSignalSource;
@property (nonatomic, strong, nullable) dispatch_source_t intSignalSource;
@end

@implementation AgyAppDelegate

- (instancetype)init {
    self = [super init];
    if (self) {
        _serverManager = [[AgyServerManager alloc] init];
        _windows = [NSMutableArray array];
        _pendingOpenFolders = [NSMutableArray array];
    }
    return self;
}

- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    [self setupSignalHandlers];
    [self setupMainMenu];
    [self setupStatusBarTray];

    AgyBrowserWindowController *first = [self createWindowWithURL:nil];
    [first showWindow:nil];
    [NSApp activateIgnoringOtherApps:YES];

    __weak typeof(self) weakSelf = self;
    self.serverManager.onReady = ^(NSURL *url) {
        __strong typeof(weakSelf) s = weakSelf;
        if (!s) return;
        s.serverReadyURL = url;
        [s handleServerReady:url];
    };

    self.serverManager.onError = ^(NSString *message) {
        __strong typeof(weakSelf) s = weakSelf;
        if (!s) return;
        if (s.windows.count == 0) {
            AgyBrowserWindowController *win = [s createWindowWithURL:nil];
            [win showWindow:nil];
        }
        for (AgyBrowserWindowController *win in s.windows) {
            [win showStartupError:message];
        }
        s.trayStatusLineItem.title = @"● 启动失败：请查看日志";
    };

    [self.serverManager start];
    self.statusPollTimer = [NSTimer scheduledTimerWithTimeInterval:5.0
                                                            target:self
                                                          selector:@selector(refreshTrayStatus)
                                                          userInfo:nil
                                                           repeats:YES];
}

- (void)setupSignalHandlers {
    signal(SIGTERM, SIG_IGN);
    signal(SIGINT, SIG_IGN);

    self.termSignalSource = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGTERM, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(self.termSignalSource, ^{
        [NSApp terminate:nil];
    });
    dispatch_resume(self.termSignalSource);

    self.intSignalSource = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, SIGINT, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(self.intSignalSource, ^{
        [NSApp terminate:nil];
    });
    dispatch_resume(self.intSignalSource);
}

- (void)applicationWillTerminate:(NSNotification *)notification {
    [self.statusPollTimer invalidate];
    [self.serverManager stop];
}

// Keep Menu Bar Tray & background Agent turns alive when last window is closed
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender {
    return NO;
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)sender hasVisibleWindows:(BOOL)flag {
    if (!flag) {
        [self showOrCreatePrimaryWindow];
    } else {
        [self.windows.firstObject.window makeKeyAndOrderFront:nil];
    }
    [NSApp activateIgnoringOtherApps:YES];
    return YES;
}

// Drag folder(s) onto Dock icon or use Finder "Open With -> Antigravity"
- (void)application:(NSApplication *)application openURLs:(NSArray<NSURL *> *)urls {
    NSMutableArray<NSString *> *dirs = [NSMutableArray array];
    NSFileManager *fm = [NSFileManager defaultManager];
    for (NSURL *url in urls) {
        if (!url.isFileURL) continue;
        BOOL isDir = NO;
        if ([fm fileExistsAtPath:url.path isDirectory:&isDir]) {
            NSString *dirPath = isDir ? url.path : url.URLByDeletingLastPathComponent.path;
            if (dirPath.length > 0 && ![dirs containsObject:dirPath]) {
                [dirs addObject:dirPath];
            }
        }
    }
    if (dirs.count == 0) return;

    if (self.serverReadyURL) {
        for (NSString *dir in dirs) {
            [self openFolderInNewWindow:dir baseURL:self.serverReadyURL];
        }
        [NSApp activateIgnoringOtherApps:YES];
    } else {
        [self.pendingOpenFolders addObjectsFromArray:dirs];
    }
}

- (void)handleServerReady:(NSURL *)baseURL {
    if (self.pendingOpenFolders.count > 0) {
        NSArray<NSString *> *folders = [self.pendingOpenFolders copy];
        [self.pendingOpenFolders removeAllObjects];
        if (self.windows.count > 0) {
            NSURL *firstURL = [self urlFromBase:baseURL queryName:@"openDir" value:folders.firstObject];
            [self.windows.firstObject loadURL:firstURL];
            for (NSUInteger i = 1; i < folders.count; i++) {
                [self openFolderInNewWindow:folders[i] baseURL:baseURL];
            }
        } else {
            for (NSString *dir in folders) {
                [self openFolderInNewWindow:dir baseURL:baseURL];
            }
        }
    } else if (self.windows.count > 0) {
        [self.windows.firstObject loadURL:baseURL];
    } else {
        AgyBrowserWindowController *win = [self createWindowWithURL:baseURL];
        [win showWindow:nil];
    }
    [self refreshTrayStatus];
}

- (NSURL *)urlFromBase:(NSURL *)baseURL queryName:(NSString *)name value:(NSString *)value {
    NSURLComponents *comps = [NSURLComponents componentsWithURL:baseURL resolvingAgainstBaseURL:NO];
    comps.queryItems = @[[NSURLQueryItem queryItemWithName:name value:value]];
    return comps.URL ?: baseURL;
}

- (AgyBrowserWindowController *)createWindowWithURL:(nullable NSURL *)initialURL {
    NSValue *anchor = nil;
    NSWindow *lastWin = self.windows.lastObject.window;
    if (lastWin) {
        NSPoint topLeft = NSMakePoint(lastWin.frame.origin.x, lastWin.frame.origin.y + lastWin.frame.size.height);
        anchor = [NSValue valueWithPoint:topLeft];
    }
    AgyBrowserWindowController *wc = [[AgyBrowserWindowController alloc] initWithInitialURL:initialURL cascadeFrom:anchor];
    __weak typeof(self) weakSelf = self;
    wc.onClosed = ^(AgyBrowserWindowController *closed) {
        [weakSelf.windows removeObject:closed];
    };
    wc.onRetryBoot = ^{
        [weakSelf.serverManager start];
    };
    wc.onOpenLogs = ^{
        [weakSelf openServerLogs];
    };
    wc.onNotify = ^(NSString *title, NSString *body) {
        [weakSelf sendNativeNotificationTitle:title body:body];
    };
    [self.windows addObject:wc];
    return wc;
}

- (void)openFolderInNewWindow:(NSString *)dirPath baseURL:(NSURL *)baseURL {
    NSURL *targetURL = [self urlFromBase:baseURL queryName:@"openDir" value:dirPath];
    AgyBrowserWindowController *wc = [self createWindowWithURL:targetURL];
    [wc showWindow:nil];
    [wc.window makeKeyAndOrderFront:nil];
}

- (void)showOrCreatePrimaryWindow {
    if (self.windows.count > 0) {
        [self.windows.firstObject showWindow:nil];
        [self.windows.firstObject.window makeKeyAndOrderFront:nil];
    } else {
        AgyBrowserWindowController *wc = [self createWindowWithURL:self.serverReadyURL];
        [wc showWindow:nil];
        [wc.window makeKeyAndOrderFront:nil];
    }
}

- (nullable AgyBrowserWindowController *)activeWindowController {
    NSWindow *keyWin = NSApp.keyWindow;
    if (keyWin) {
        for (AgyBrowserWindowController *wc in self.windows) {
            if (wc.window == keyWin) return wc;
        }
    }
    return self.windows.firstObject;
}

#pragma mark - Native Menu Bar Status Tray

- (NSImage *)drawMenuBarOrbitIcon {
    NSSize size = NSMakeSize(18, 18);
    NSImage *img = [NSImage imageWithSize:size flipped:NO drawingHandler:^BOOL(NSRect dstRect) {
        CGContextRef ctx = [[NSGraphicsContext currentContext] CGContext];
        CGContextSetAllowsAntialiasing(ctx, true);
        [[NSColor blackColor] setStroke];
        [[NSColor blackColor] setFill];

        CGPoint c = CGPointMake(9.0, 9.0);
        CGFloat angle = -28.0 * M_PI / 180.0;
        CGFloat rx = 7.2;
        CGFloat ry = 3.4;

        // Tilted orbital ring
        CGContextSaveGState(ctx);
        CGContextTranslateCTM(ctx, c.x, c.y);
        CGContextRotateCTM(ctx, angle);
        CGContextSetLineWidth(ctx, 1.45);
        CGContextStrokeEllipseInRect(ctx, CGRectMake(-rx, -ry, rx * 2.0, ry * 2.0));
        CGContextRestoreGState(ctx);

        // Central core dot
        CGContextFillEllipseInRect(ctx, CGRectMake(c.x - 2.4, c.y - 2.4, 4.8, 4.8));

        // Orbiting satellite dot
        CGFloat t = 0.22 * M_PI;
        CGFloat lx = rx * cos(t);
        CGFloat ly = ry * sin(t);
        CGFloat sx = c.x + lx * cos(angle) - ly * sin(angle);
        CGFloat sy = c.y + lx * sin(angle) + ly * cos(angle);
        CGContextFillEllipseInRect(ctx, CGRectMake(sx - 1.5, sy - 1.5, 3.0, 3.0));
        return YES;
    }];
    img.template = YES;
    return img;
}

- (void)setupStatusBarTray {
    NSStatusItem *item = [[NSStatusBar systemStatusBar] statusItemWithLength:NSVariableStatusItemLength];
    item.button.image = [self drawMenuBarOrbitIcon];
    item.button.imagePosition = NSImageLeading;
    item.button.toolTip = @"Orbit";

    NSMenu *menu = [[NSMenu alloc] init];
    menu.delegate = self;

    NSMenuItem *statusLine = [[NSMenuItem alloc] initWithTitle:@"● 正在连接 Orbit ACP…" action:nil keyEquivalent:@""];
    statusLine.enabled = NO;
    [menu addItem:statusLine];
    self.trayStatusLineItem = statusLine;

    NSMenuItem *profileLine = [[NSMenuItem alloc] initWithTitle:@"" action:nil keyEquivalent:@""];
    profileLine.enabled = NO;
    profileLine.hidden = YES;
    [menu addItem:profileLine];
    self.trayProfileLineItem = profileLine;

    [menu addItem:[NSMenuItem separatorItem]];

    NSMenuItem *showItem = [[NSMenuItem alloc] initWithTitle:@"显示 Orbit 主窗口" action:@selector(handleShowMainWindow:) keyEquivalent:@""];
    showItem.target = self;
    [menu addItem:showItem];

    NSMenuItem *newWinItem = [[NSMenuItem alloc] initWithTitle:@"新建独立窗口" action:@selector(handleNewWindow:) keyEquivalent:@"n"];
    newWinItem.target = self;
    [menu addItem:newWinItem];

    NSMenuItem *openDirItem = [[NSMenuItem alloc] initWithTitle:@"打开工作区文件夹…" action:@selector(handleOpenWorkspaceFolder:) keyEquivalent:@"o"];
    openDirItem.target = self;
    [menu addItem:openDirItem];

    [menu addItem:[NSMenuItem separatorItem]];

    NSMenuItem *openBrowserItem = [[NSMenuItem alloc] initWithTitle:@"在系统浏览器中打开" action:@selector(handleOpenInBrowser:) keyEquivalent:@""];
    openBrowserItem.target = self;
    [menu addItem:openBrowserItem];

    NSMenuItem *restartAcpItem = [[NSMenuItem alloc] initWithTitle:@"重启 ACP 引擎" action:@selector(handleRestartAcp:) keyEquivalent:@""];
    restartAcpItem.target = self;
    [menu addItem:restartAcpItem];

    NSMenuItem *logsItem = [[NSMenuItem alloc] initWithTitle:@"查看服务日志 (server.log)" action:@selector(handleOpenServerLogs:) keyEquivalent:@""];
    logsItem.target = self;
    [menu addItem:logsItem];

    [menu addItem:[NSMenuItem separatorItem]];

    NSMenuItem *quitItem = [[NSMenuItem alloc] initWithTitle:@"退出 Orbit" action:@selector(terminate:) keyEquivalent:@"q"];
    [menu addItem:quitItem];

    item.menu = menu;
    self.statusItem = item;
    self.statusMenu = menu;
}

- (void)menuWillOpen:(NSMenu *)menu {
    if (menu == self.statusMenu) {
        [self refreshTrayStatus];
    }
}

- (void)refreshTrayStatus {
    __weak typeof(self) weakSelf = self;
    [self.serverManager fetchLiveStatusWithCompletion:^(AgyLiveServerStatus * _Nullable st) {
        __strong typeof(weakSelf) s = weakSelf;
        if (!s) return;
        if (!st) {
            s.trayStatusLineItem.title = @"○ ACP 服务启动中…";
            s.statusItem.button.title = @"";
            return;
        }
        if (!st.connected) {
            s.trayStatusLineItem.title = @"○ ACP 未连接";
            s.statusItem.button.title = @"";
        } else if (st.runningSessions > 0) {
            s.trayStatusLineItem.title = [NSString stringWithFormat:@"⚡ %ld 个 Agent 运行中 · 共 %ld 活跃会话", (long)st.runningSessions, (long)st.activeSessions];
            s.statusItem.button.title = [NSString stringWithFormat:@" %ld", (long)st.runningSessions];
        } else {
            s.trayStatusLineItem.title = [NSString stringWithFormat:@"● ACP 已连接 · %ld 个活跃会话", (long)st.activeSessions];
            s.statusItem.button.title = @"";
        }
        if (st.profileName.length > 0) {
            s.trayProfileLineItem.title = [NSString stringWithFormat:@"Profile: %@", st.profileName];
            s.trayProfileLineItem.hidden = NO;
        } else {
            s.trayProfileLineItem.hidden = YES;
        }
    }];
}

#pragma mark - Native Application Main Menu

- (void)setupMainMenu {
    NSMenu *mainMenu = [[NSMenu alloc] init];

    // App Menu
    NSMenuItem *appItem = [[NSMenuItem alloc] init];
    NSMenu *appMenu = [[NSMenu alloc] initWithTitle:@"Orbit"];
    [appMenu addItemWithTitle:@"关于 Orbit" action:@selector(orderFrontStandardAboutPanel:) keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *restartItem = [[NSMenuItem alloc] initWithTitle:@"重启 ACP 引擎" action:@selector(handleRestartAcp:) keyEquivalent:@""];
    restartItem.target = self;
    [appMenu addItem:restartItem];
    NSMenuItem *logItem = [[NSMenuItem alloc] initWithTitle:@"查看服务日志" action:@selector(handleOpenServerLogs:) keyEquivalent:@""];
    logItem.target = self;
    [appMenu addItem:logItem];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:@"隐藏 Orbit" action:@selector(hide:) keyEquivalent:@"h"];
    NSMenuItem *hideOthers = [appMenu addItemWithTitle:@"隐藏其他" action:@selector(hideOtherApplications:) keyEquivalent:@"h"];
    hideOthers.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagOption;
    [appMenu addItemWithTitle:@"显示全部" action:@selector(unhideAllApplications:) keyEquivalent:@""];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItemWithTitle:@"退出 Orbit" action:@selector(terminate:) keyEquivalent:@"q"];
    appItem.submenu = appMenu;
    [mainMenu addItem:appItem];

    // File Menu
    NSMenuItem *fileItem = [[NSMenuItem alloc] init];
    NSMenu *fileMenu = [[NSMenu alloc] initWithTitle:@"文件"];
    NSMenuItem *newWin = [[NSMenuItem alloc] initWithTitle:@"新建窗口" action:@selector(handleNewWindow:) keyEquivalent:@"n"];
    newWin.target = self;
    [fileMenu addItem:newWin];
    NSMenuItem *newSess = [[NSMenuItem alloc] initWithTitle:@"在当前窗口新建会话" action:@selector(handleNewSession:) keyEquivalent:@"N"];
    newSess.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    newSess.target = self;
    [fileMenu addItem:newSess];
    NSMenuItem *openFolder = [[NSMenuItem alloc] initWithTitle:@"打开工作区文件夹…" action:@selector(handleOpenWorkspaceFolder:) keyEquivalent:@"o"];
    openFolder.target = self;
    [fileMenu addItem:openFolder];
    [fileMenu addItem:[NSMenuItem separatorItem]];
    [fileMenu addItemWithTitle:@"关闭窗口" action:@selector(performClose:) keyEquivalent:@"w"];
    fileItem.submenu = fileMenu;
    [mainMenu addItem:fileItem];

    // Edit Menu (Essential so Cmd+C / Cmd+V / Cmd+X / Cmd+A / Cmd+Z work natively in WKWebView!)
    NSMenuItem *editItem = [[NSMenuItem alloc] init];
    NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"编辑"];
    [editMenu addItemWithTitle:@"撤销" action:NSSelectorFromString(@"undo:") keyEquivalent:@"z"];
    [editMenu addItemWithTitle:@"重做" action:NSSelectorFromString(@"redo:") keyEquivalent:@"Z"];
    [editMenu addItem:[NSMenuItem separatorItem]];
    [editMenu addItemWithTitle:@"剪切" action:@selector(cut:) keyEquivalent:@"x"];
    [editMenu addItemWithTitle:@"拷贝" action:@selector(copy:) keyEquivalent:@"c"];
    [editMenu addItemWithTitle:@"粘贴" action:@selector(paste:) keyEquivalent:@"v"];
    [editMenu addItemWithTitle:@"全选" action:@selector(selectAll:) keyEquivalent:@"a"];
    editItem.submenu = editMenu;
    [mainMenu addItem:editItem];

    // View Menu
    NSMenuItem *viewItem = [[NSMenuItem alloc] init];
    NSMenu *viewMenu = [[NSMenu alloc] initWithTitle:@"显示"];
    NSMenuItem *reloadItem = [[NSMenuItem alloc] initWithTitle:@"重新加载界面" action:@selector(handleReload:) keyEquivalent:@"r"];
    reloadItem.target = self;
    [viewMenu addItem:reloadItem];
    [viewMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *zoomReset = [[NSMenuItem alloc] initWithTitle:@"实际大小" action:@selector(handleZoomReset:) keyEquivalent:@"0"];
    zoomReset.target = self;
    [viewMenu addItem:zoomReset];
    NSMenuItem *zoomInItem = [[NSMenuItem alloc] initWithTitle:@"放大" action:@selector(handleZoomIn:) keyEquivalent:@"+"];
    zoomInItem.target = self;
    [viewMenu addItem:zoomInItem];
    NSMenuItem *zoomOutItem = [[NSMenuItem alloc] initWithTitle:@"缩小" action:@selector(handleZoomOut:) keyEquivalent:@"-"];
    zoomOutItem.target = self;
    [viewMenu addItem:zoomOutItem];
    [viewMenu addItem:[NSMenuItem separatorItem]];
    NSMenuItem *fullScreen = [viewMenu addItemWithTitle:@"进入全屏幕" action:@selector(toggleFullScreen:) keyEquivalent:@"f"];
    fullScreen.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagControl;
    viewItem.submenu = viewMenu;
    [mainMenu addItem:viewItem];

    // Window Menu
    NSMenuItem *winItem = [[NSMenuItem alloc] init];
    NSMenu *winMenu = [[NSMenu alloc] initWithTitle:@"窗口"];
    [winMenu addItemWithTitle:@"最小化" action:@selector(performMiniaturize:) keyEquivalent:@"m"];
    [winMenu addItemWithTitle:@"缩放" action:@selector(performZoom:) keyEquivalent:@""];
    [winMenu addItem:[NSMenuItem separatorItem]];
    [winMenu addItemWithTitle:@"前置全部窗口" action:@selector(arrangeInFront:) keyEquivalent:@""];
    winItem.submenu = winMenu;
    [mainMenu addItem:winItem];

    NSApp.mainMenu = mainMenu;
    NSApp.windowsMenu = winMenu;
}

#pragma mark - Actions

- (void)handleShowMainWindow:(id)sender {
    [self showOrCreatePrimaryWindow];
    [NSApp activateIgnoringOtherApps:YES];
}

- (void)handleNewWindow:(id)sender {
    if (!self.serverReadyURL) {
        [self showOrCreatePrimaryWindow];
        return;
    }
    NSURL *url = [self urlFromBase:self.serverReadyURL queryName:@"newWindow" value:@"1"];
    AgyBrowserWindowController *wc = [self createWindowWithURL:url];
    [wc showWindow:nil];
    [wc.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
}

- (void)handleNewSession:(id)sender {
    [[self activeWindowController] triggerNewSession];
}

- (void)handleOpenWorkspaceFolder:(id)sender {
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.title = @"选择工作区项目目录";
    panel.prompt = @"打开工作区";
    panel.canChooseDirectories = YES;
    panel.canChooseFiles = NO;
    panel.allowsMultipleSelection = NO;
    [NSApp activateIgnoringOtherApps:YES];
    if ([panel runModal] != NSModalResponseOK || !panel.URL) return;

    if (self.serverReadyURL) {
        [self openFolderInNewWindow:panel.URL.path baseURL:self.serverReadyURL];
    } else {
        [self.pendingOpenFolders addObject:panel.URL.path];
    }
}

- (void)handleOpenInBrowser:(id)sender {
    if (self.serverReadyURL) {
        [[NSWorkspace sharedWorkspace] openURL:self.serverReadyURL];
    }
}

- (void)handleRestartAcp:(id)sender {
    __weak typeof(self) weakSelf = self;
    [self.serverManager restartAcpWithCompletion:^(__unused BOOL ok) {
        [weakSelf refreshTrayStatus];
    }];
}

- (void)handleOpenServerLogs:(id)sender {
    [self openServerLogs];
}

- (void)openServerLogs {
    [[NSWorkspace sharedWorkspace] openURL:self.serverManager.logFileURL];
}

- (void)handleReload:(id)sender {
    [[self activeWindowController] reloadPage];
}

- (void)handleZoomIn:(id)sender {
    [[self activeWindowController] zoomIn];
}

- (void)handleZoomOut:(id)sender {
    [[self activeWindowController] zoomOut];
}

- (void)handleZoomReset:(id)sender {
    [[self activeWindowController] resetZoom];
}

- (void)sendNativeNotificationTitle:(NSString *)title body:(NSString *)body {
    NSTask *proc = [[NSTask alloc] init];
    proc.executableURL = [NSURL fileURLWithPath:@"/usr/bin/osascript"];
    proc.arguments = @[
        @"-e",
        @"on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run",
        title ?: @"Orbit",
        body ?: @"",
    ];
    [proc launchAndReturnError:nil];
}

@end
