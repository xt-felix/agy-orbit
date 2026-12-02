#import <Cocoa/Cocoa.h>

NS_ASSUME_NONNULL_BEGIN

@interface AgyBrowserWindowController : NSWindowController
@property (nonatomic, copy, nullable) void (^onClosed)(AgyBrowserWindowController *controller);
@property (nonatomic, copy, nullable) void (^onRetryBoot)(void);
@property (nonatomic, copy, nullable) void (^onOpenLogs)(void);
@property (nonatomic, copy, nullable) void (^onNotify)(NSString *title, NSString *body);

- (instancetype)initWithInitialURL:(nullable NSURL *)initialURL cascadeFrom:(nullable NSValue *)anchorPoint;
- (void)loadURL:(NSURL *)url;
- (void)showStartupError:(NSString *)message;
- (void)openDirectoryInPlace:(NSString *)dirPath;
- (void)triggerNewSession;
- (void)reloadPage;
- (void)zoomIn;
- (void)zoomOut;
- (void)resetZoom;
@end

NS_ASSUME_NONNULL_END
