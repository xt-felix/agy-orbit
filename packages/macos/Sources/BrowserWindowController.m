#import "BrowserWindowController.h"
#import <WebKit/WebKit.h>

@interface AgyWeakMessageProxy : NSObject <WKScriptMessageHandler>
@property (nonatomic, weak) id<WKScriptMessageHandler> target;
- (instancetype)initWithTarget:(id<WKScriptMessageHandler>)target;
@end

@implementation AgyWeakMessageProxy
- (instancetype)initWithTarget:(id<WKScriptMessageHandler>)target {
    self = [super init];
    if (self) _target = target;
    return self;
}
- (void)userContentController:(WKUserContentController *)userContentController
      didReceiveScriptMessage:(WKScriptMessage *)message {
    [self.target userContentController:userContentController didReceiveScriptMessage:message];
}
@end

@interface AgyDropWebView : WKWebView
@property (nonatomic, copy, nullable) void (^onDropDirectory)(NSString *dirPath);
@end

@implementation AgyDropWebView

- (instancetype)initWithFrame:(CGRect)frame configuration:(WKWebViewConfiguration *)configuration {
    self = [super initWithFrame:frame configuration:configuration];
    if (self) {
        [self registerForDraggedTypes:@[NSPasteboardTypeFileURL]];
    }
    return self;
}

- (nullable NSString *)droppedDirectoryFromDraggingInfo:(id<NSDraggingInfo>)sender {
    NSArray<NSURL *> *urls = [sender.draggingPasteboard
        readObjectsForClasses:@[[NSURL class]]
                      options:@{NSPasteboardURLReadingFileURLsOnlyKey: @YES}];
    NSFileManager *fm = [NSFileManager defaultManager];
    for (NSURL *url in urls) {
        BOOL isDir = NO;
        if ([fm fileExistsAtPath:url.path isDirectory:&isDir] && isDir) {
            return url.path;
        }
    }
    return nil;
}

- (NSDragOperation)draggingEntered:(id<NSDraggingInfo>)sender {
    if ([self droppedDirectoryFromDraggingInfo:sender]) {
        return NSDragOperationCopy;
    }
    return [super draggingEntered:sender];
}

- (BOOL)performDragOperation:(id<NSDraggingInfo>)sender {
    NSString *dir = [self droppedDirectoryFromDraggingInfo:sender];
    if (dir && self.onDropDirectory) {
        self.onDropDirectory(dir);
        return YES;
    }
    return [super performDragOperation:sender];
}

@end

@interface AgyBrowserWindowController () <NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKDownloadDelegate>
@property (nonatomic, strong) AgyDropWebView *webView;
@property (nonatomic, strong) NSView *loadingOverlay;
@property (nonatomic, strong) NSTextField *loadingLabel;
@property (nonatomic, strong) NSProgressIndicator *spinner;
@property (nonatomic, strong) NSButton *retryButton;
@property (nonatomic, strong) NSButton *logsButton;
@property (nonatomic, strong, nullable) NSURL *pendingURL;
@property (nonatomic, assign) CGFloat zoomFactor;
@end

@implementation AgyBrowserWindowController

- (instancetype)initWithInitialURL:(nullable NSURL *)initialURL cascadeFrom:(nullable NSValue *)anchorPoint {
    NSRect contentRect = NSMakeRect(0, 0, 1380, 880);
    NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable |
                              NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable;
    NSWindow *win = [[NSWindow alloc] initWithContentRect:contentRect
                                                styleMask:style
                                                  backing:NSBackingStoreBuffered
                                                    defer:NO];
    win.title = @"Orbit";
    win.minSize = NSMakeSize(860, 580);
    win.tabbingMode = NSWindowTabbingModePreferred;
    win.titlebarAppearsTransparent = YES;
    win.releasedWhenClosed = NO;
    win.backgroundColor = [NSColor colorWithCalibratedRed:0.035 green:0.035 blue:0.043 alpha:1.0];
    win.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];

    self = [super initWithWindow:win];
    if (self) {
        _zoomFactor = 1.0;
        win.delegate = self;

        WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
        cfg.websiteDataStore = [WKWebsiteDataStore defaultDataStore];
        cfg.preferences.javaScriptCanOpenWindowsAutomatically = YES;
        @try {
            [cfg.preferences setValue:@YES forKey:@"developerExtrasEnabled"];
        } @catch (__unused NSException *ex) {
        }

        NSString *injectJS =
            @"window.__AGY_DESKTOP__ = { platform: 'macos', version: '2.0.0' };"
            @"document.documentElement.dataset.desktopApp = 'macos';";
        WKUserScript *script = [[WKUserScript alloc] initWithSource:injectJS
                                                      injectionTime:WKUserScriptInjectionTimeAtDocumentStart
                                                   forMainFrameOnly:YES];
        [cfg.userContentController addUserScript:script];
        [cfg.userContentController addScriptMessageHandler:[[AgyWeakMessageProxy alloc] initWithTarget:self]
                                                      name:@"agyDesktop"];

        _webView = [[AgyDropWebView alloc] initWithFrame:contentRect configuration:cfg];
        _webView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        _webView.navigationDelegate = self;
        _webView.UIDelegate = self;
        @try {
            [_webView setValue:@NO forKey:@"drawsBackground"];
        } @catch (__unused NSException *ex) {
        }

        __weak typeof(self) weakSelf = self;
        _webView.onDropDirectory = ^(NSString *dirPath) {
            [weakSelf openDirectoryInPlace:dirPath];
        };

        // Native dark loading overlay while Node sidecar boots
        _loadingOverlay = [[NSView alloc] initWithFrame:contentRect];
        _loadingOverlay.wantsLayer = YES;
        _loadingOverlay.layer.backgroundColor = [NSColor colorWithCalibratedRed:0.035 green:0.035 blue:0.043 alpha:1.0].CGColor;
        _loadingOverlay.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;

        _spinner = [[NSProgressIndicator alloc] init];
        _spinner.style = NSProgressIndicatorStyleSpinning;
        _spinner.controlSize = NSControlSizeRegular;
        _spinner.translatesAutoresizingMaskIntoConstraints = NO;
        [_spinner startAnimation:nil];

        _loadingLabel = [NSTextField labelWithString:@"Starting Orbit Engine…"];
        _loadingLabel.font = [NSFont systemFontOfSize:13 weight:NSFontWeightMedium];
        _loadingLabel.textColor = [NSColor colorWithCalibratedWhite:0.86 alpha:1.0];
        _loadingLabel.alignment = NSTextAlignmentCenter;
        _loadingLabel.lineBreakMode = NSLineBreakByWordWrapping;
        _loadingLabel.maximumNumberOfLines = 4;
        _loadingLabel.translatesAutoresizingMaskIntoConstraints = NO;

        _retryButton = [NSButton buttonWithTitle:@"重试启动" target:self action:@selector(handleRetryClick:)];
        _retryButton.bezelStyle = NSBezelStyleRounded;
        _retryButton.hidden = YES;

        _logsButton = [NSButton buttonWithTitle:@"打开运行日志" target:self action:@selector(handleLogsClick:)];
        _logsButton.bezelStyle = NSBezelStyleRounded;
        _logsButton.hidden = YES;

        NSStackView *btnRow = [NSStackView stackViewWithViews:@[_retryButton, _logsButton]];
        btnRow.orientation = NSUserInterfaceLayoutOrientationHorizontal;
        btnRow.spacing = 10;

        NSStackView *stack = [NSStackView stackViewWithViews:@[_spinner, _loadingLabel, btnRow]];
        stack.orientation = NSUserInterfaceLayoutOrientationVertical;
        stack.alignment = NSLayoutAttributeCenterX;
        stack.spacing = 12;
        stack.translatesAutoresizingMaskIntoConstraints = NO;

        [_loadingOverlay addSubview:stack];
        [NSLayoutConstraint activateConstraints:@[
            [stack.centerXAnchor constraintEqualToAnchor:_loadingOverlay.centerXAnchor],
            [stack.centerYAnchor constraintEqualToAnchor:_loadingOverlay.centerYAnchor],
            [_loadingLabel.widthAnchor constraintLessThanOrEqualToConstant:460],
        ]];

        NSView *container = [[NSView alloc] initWithFrame:contentRect];
        container.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [container addSubview:_webView];
        [container addSubview:_loadingOverlay];
        win.contentView = container;

        if (anchorPoint) {
            NSPoint pt = anchorPoint.pointValue;
            [win setFrameTopLeftPoint:NSMakePoint(pt.x + 28, pt.y - 28)];
        } else {
            [win center];
        }

        if (initialURL) {
            [self loadURL:initialURL];
        }
    }
    return self;
}

- (void)dealloc {
    [_webView.configuration.userContentController removeScriptMessageHandlerForName:@"agyDesktop"];
}

- (void)loadURL:(NSURL *)url {
    self.pendingURL = url;
    self.loadingOverlay.hidden = NO;
    self.loadingOverlay.alphaValue = 1.0;
    self.spinner.hidden = NO;
    [self.spinner startAnimation:nil];
    self.retryButton.hidden = YES;
    self.logsButton.hidden = YES;
    self.loadingLabel.stringValue = @"Loading Orbit Workspace…";
    [self.webView loadRequest:[NSURLRequest requestWithURL:url]];
}

- (void)showStartupError:(NSString *)message {
    self.loadingOverlay.hidden = NO;
    self.loadingOverlay.alphaValue = 1.0;
    [self.spinner stopAnimation:nil];
    self.spinner.hidden = YES;
    self.loadingLabel.stringValue = message;
    self.retryButton.hidden = NO;
    self.logsButton.hidden = NO;
}

- (void)openDirectoryInPlace:(NSString *)dirPath {
    NSData *jsonData = [NSJSONSerialization dataWithJSONObject:@{@"path": dirPath} options:0 error:nil];
    if (jsonData) {
        NSString *jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
        NSString *js = [NSString stringWithFormat:@"window.dispatchEvent(new CustomEvent('agy-desktop-open-dir', { detail: %@ }));", jsonStr];
        [self.webView evaluateJavaScript:js completionHandler:nil];
    }
    [self.window makeKeyAndOrderFront:nil];
}

- (void)triggerNewSession {
    [self.webView evaluateJavaScript:@"window.dispatchEvent(new CustomEvent('agy-desktop-new-session'));" completionHandler:nil];
}

- (void)reloadPage {
    if (self.webView.URL) {
        [self.webView reload];
    } else if (self.pendingURL) {
        [self loadURL:self.pendingURL];
    }
}

- (void)zoomIn {
    self.zoomFactor = MIN(1.8, self.zoomFactor + 0.1);
    self.webView.pageZoom = self.zoomFactor;
}

- (void)zoomOut {
    self.zoomFactor = MAX(0.6, self.zoomFactor - 0.1);
    self.webView.pageZoom = self.zoomFactor;
}

- (void)resetZoom {
    self.zoomFactor = 1.0;
    self.webView.pageZoom = 1.0;
}

- (void)handleRetryClick:(id)sender {
    self.loadingLabel.stringValue = @"正在重试启动 Orbit 引擎…";
    self.spinner.hidden = NO;
    [self.spinner startAnimation:nil];
    self.retryButton.hidden = YES;
    self.logsButton.hidden = YES;
    if (self.onRetryBoot) self.onRetryBoot();
}

- (void)handleLogsClick:(id)sender {
    if (self.onOpenLogs) self.onOpenLogs();
}

#pragma mark - NSWindowDelegate

- (void)windowWillClose:(NSNotification *)notification {
    if (self.onClosed) self.onClosed(self);
}

#pragma mark - WKScriptMessageHandler

- (void)userContentController:(WKUserContentController *)userContentController
      didReceiveScriptMessage:(WKScriptMessage *)message {
    NSDictionary *body = [message.body isKindOfClass:[NSDictionary class]] ? message.body : nil;
    NSString *type = [body[@"type"] isKindOfClass:[NSString class]] ? body[@"type"] : nil;
    if (!type) return;

    if ([type isEqualToString:@"theme"]) {
        NSString *theme = [body[@"theme"] isKindOfClass:[NSString class]] ? body[@"theme"] : @"dark";
        if ([theme isEqualToString:@"light"]) {
            self.window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameAqua];
            self.window.backgroundColor = [NSColor colorWithCalibratedRed:0.973 green:0.980 blue:0.988 alpha:1.0];
        } else {
            self.window.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
            self.window.backgroundColor = [NSColor colorWithCalibratedRed:0.035 green:0.035 blue:0.043 alpha:1.0];
        }
    } else if ([type isEqualToString:@"title"]) {
        NSString *title = [body[@"title"] isKindOfClass:[NSString class]] ? body[@"title"] : nil;
        if (title.length > 0) {
            self.window.title = title;
        }
    } else if ([type isEqualToString:@"notify"]) {
        NSString *title = [body[@"title"] isKindOfClass:[NSString class]] ? body[@"title"] : @"Orbit";
        NSString *text = [body[@"body"] isKindOfClass:[NSString class]] ? body[@"body"] : @"";
        if (self.onNotify) self.onNotify(title, text);
    }
}

#pragma mark - WKNavigationDelegate

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    [self.spinner stopAnimation:nil];
    __weak typeof(self) weakSelf = self;
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *ctx) {
        ctx.duration = 0.18;
        weakSelf.loadingOverlay.animator.alphaValue = 0.0;
    } completionHandler:^{
        weakSelf.loadingOverlay.hidden = YES;
        weakSelf.loadingOverlay.alphaValue = 1.0;
    }];
}

- (void)webView:(WKWebView *)webView
decidePolicyForNavigationAction:(WKNavigationAction *)navigationAction
decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *url = navigationAction.request.URL;
    if (!url) {
        decisionHandler(WKNavigationActionPolicyAllow);
        return;
    }
    if (navigationAction.shouldPerformDownload) {
        decisionHandler(WKNavigationActionPolicyDownload);
        return;
    }
    NSString *scheme = url.scheme.lowercaseString;
    if ([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"]) {
        NSString *host = url.host.lowercaseString;
        if (![host isEqualToString:@"127.0.0.1"] && ![host isEqualToString:@"localhost"]) {
            [[NSWorkspace sharedWorkspace] openURL:url];
            decisionHandler(WKNavigationActionPolicyCancel);
            return;
        }
    }
    decisionHandler(WKNavigationActionPolicyAllow);
}

- (void)webView:(WKWebView *)webView
navigationAction:(WKNavigationAction *)navigationAction
didBecomeDownload:(WKDownload *)download {
    download.delegate = self;
}

- (void)webView:(WKWebView *)webView
navigationResponse:(WKNavigationResponse *)navigationResponse
didBecomeDownload:(WKDownload *)download {
    download.delegate = self;
}

#pragma mark - WKDownloadDelegate

- (void)download:(WKDownload *)download
decideDestinationUsingResponse:(NSURLResponse *)response
suggestedFilename:(NSString *)suggestedFilename
completionHandler:(void (^)(NSURL * _Nullable))completionHandler {
    NSSavePanel *panel = [NSSavePanel savePanel];
    panel.nameFieldStringValue = suggestedFilename.length > 0 ? suggestedFilename : @"orbit_export.md";
    panel.canCreateDirectories = YES;
    if (!self.window) {
        completionHandler(nil);
        return;
    }
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        completionHandler(result == NSModalResponseOK ? panel.URL : nil);
    }];
}

#pragma mark - WKUIDelegate

- (nullable WKWebView *)webView:(WKWebView *)webView
createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
            forNavigationAction:(WKNavigationAction *)navigationAction
                 windowFeatures:(WKWindowFeatures *)windowFeatures {
    NSURL *url = navigationAction.request.URL;
    if (url) {
        NSString *host = url.host.lowercaseString;
        if (![host isEqualToString:@"127.0.0.1"] && ![host isEqualToString:@"localhost"]) {
            [[NSWorkspace sharedWorkspace] openURL:url];
        } else {
            [webView loadRequest:navigationAction.request];
        }
    }
    return nil;
}

- (void)webView:(WKWebView *)webView
runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(NSArray<NSURL *> * _Nullable))completionHandler {
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
    panel.canChooseDirectories = parameters.allowsDirectories;
    panel.canChooseFiles = YES;
    if (!self.window) {
        completionHandler(nil);
        return;
    }
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        completionHandler(result == NSModalResponseOK ? panel.URLs : nil);
    }];
}

- (void)webView:(WKWebView *)webView
runJavaScriptAlertPanelWithMessage:(NSString *)message
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(void))completionHandler {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"Orbit";
    alert.informativeText = message;
    [alert addButtonWithTitle:@"确定"];
    if (self.window) {
        [alert beginSheetModalForWindow:self.window completionHandler:^(__unused NSModalResponse resp) {
            completionHandler();
        }];
    } else {
        [alert runModal];
        completionHandler();
    }
}

- (void)webView:(WKWebView *)webView
runJavaScriptConfirmPanelWithMessage:(NSString *)message
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(BOOL))completionHandler {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"Orbit";
    alert.informativeText = message;
    [alert addButtonWithTitle:@"确定"];
    [alert addButtonWithTitle:@"取消"];
    if (self.window) {
        [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse resp) {
            completionHandler(resp == NSAlertFirstButtonReturn);
        }];
    } else {
        completionHandler([alert runModal] == NSAlertFirstButtonReturn);
    }
}

- (void)webView:(WKWebView *)webView
runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt
defaultText:(nullable NSString *)defaultText
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(NSString * _Nullable))completionHandler {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = prompt;
    [alert addButtonWithTitle:@"确定"];
    [alert addButtonWithTitle:@"取消"];
    NSTextField *input = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 320, 24)];
    input.stringValue = defaultText ?: @"";
    alert.accessoryView = input;
    if (self.window) {
        [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse resp) {
            completionHandler(resp == NSAlertFirstButtonReturn ? input.stringValue : nil);
        }];
    } else {
        NSModalResponse resp = [alert runModal];
        completionHandler(resp == NSAlertFirstButtonReturn ? input.stringValue : nil);
    }
}

@end
