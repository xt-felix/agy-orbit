#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

@interface AgyLiveServerStatus : NSObject
@property (nonatomic, assign) BOOL connected;
@property (nonatomic, assign) BOOL authenticated;
@property (nonatomic, assign) NSInteger activeSessions;
@property (nonatomic, assign) NSInteger runningSessions;
@property (nonatomic, copy, nullable) NSString *profileName;
@end

@interface AgyServerManager : NSObject
@property (nonatomic, readonly) NSInteger port;
@property (nonatomic, copy, readonly) NSString *authToken;
@property (nonatomic, strong, readonly, nullable) NSURL *baseURL;
@property (nonatomic, strong, readonly) NSURL *logFileURL;
@property (nonatomic, copy, nullable) void (^onReady)(NSURL *url);
@property (nonatomic, copy, nullable) void (^onError)(NSString *message);

- (void)start;
- (void)stop;
- (void)fetchLiveStatusWithCompletion:(void (^)(AgyLiveServerStatus * _Nullable status))completion;
- (void)restartAcpWithCompletion:(void (^ _Nullable)(BOOL ok))completion;
@end

NS_ASSUME_NONNULL_END
