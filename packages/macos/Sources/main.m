#import <Cocoa/Cocoa.h>
#import "AppDelegate.h"

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        NSApplication *app = [NSApplication sharedApplication];
        [app setActivationPolicy:NSApplicationActivationPolicyRegular];
        AgyAppDelegate *delegate = [[AgyAppDelegate alloc] init];
        app.delegate = delegate;
        [app run];
    }
    return 0;
}
