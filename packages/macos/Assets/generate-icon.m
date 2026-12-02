#import <Cocoa/Cocoa.h>
#import <math.h>

static NSData *RenderOrbitIconPNG(NSInteger pixelSize) {
    CGFloat s = (CGFloat)pixelSize;
    NSBitmapImageRep *rep = [[NSBitmapImageRep alloc]
        initWithBitmapDataPlanes:NULL
                      pixelsWide:pixelSize
                      pixelsHigh:pixelSize
                   bitsPerSample:8
                 samplesPerPixel:4
                        hasAlpha:YES
                        isPlanar:NO
                  colorSpaceName:NSDeviceRGBColorSpace
                     bytesPerRow:0
                    bitsPerPixel:0];
    if (!rep) return nil;

    [NSGraphicsContext saveGraphicsState];
    NSGraphicsContext *gctx = [NSGraphicsContext graphicsContextWithBitmapImageRep:rep];
    [NSGraphicsContext setCurrentContext:gctx];
    CGContextRef ctx = [gctx CGContext];
    CGContextSetAllowsAntialiasing(ctx, true);
    CGContextSetShouldAntialias(ctx, true);

    CGFloat inset = s * 0.095;
    CGRect rect = CGRectMake(inset, inset, s - inset * 2.0, s - inset * 2.0);
    CGFloat radius = rect.size.width * 0.225;
    CGPathRef clipPath = CGPathCreateWithRoundedRect(rect, radius, radius, NULL);

    // Subtle macOS icon drop shadow
    CGContextSaveGState(ctx);
    CGColorRef shadowColor = CGColorCreateGenericRGB(0, 0, 0, 0.42);
    CGContextSetShadowWithColor(ctx, CGSizeMake(0, -s * 0.018), s * 0.045, shadowColor);
    CGColorRelease(shadowColor);
    CGContextAddPath(ctx, clipPath);
    CGContextSetRGBFillColor(ctx, 0.06, 0.07, 0.14, 1.0);
    CGContextFillPath(ctx);
    CGContextRestoreGState(ctx);

    // Clip inside rounded squircle
    CGContextSaveGState(ctx);
    CGContextAddPath(ctx, clipPath);
    CGContextClip(ctx);

    CGColorSpaceRef cs = CGColorSpaceCreateDeviceRGB();

    // Deep cosmic obsidian -> indigo -> vibrant royal violet gradient
    CGFloat bgComps[] = {
        0.045, 0.055, 0.12, 1.0,
        0.11,  0.12,  0.30, 1.0,
        0.24,  0.22,  0.66, 1.0,
    };
    CGFloat bgLocs[] = {0.0, 0.54, 1.0};
    CGGradientRef bgGrad = CGGradientCreateWithColorComponents(cs, bgComps, bgLocs, 3);
    CGContextDrawLinearGradient(
        ctx, bgGrad,
        CGPointMake(CGRectGetMinX(rect), CGRectGetMinY(rect)),
        CGPointMake(CGRectGetMaxX(rect), CGRectGetMaxY(rect)),
        0
    );
    CGGradientRelease(bgGrad);

    // Soft cyan-indigo cosmic nebula glow behind center core
    CGFloat glowComps[] = {
        0.46, 0.72, 1.0, 0.50,
        0.34, 0.36, 0.96, 0.22,
        0.16, 0.18, 0.52, 0.0,
    };
    CGFloat glowLocs[] = {0.0, 0.44, 1.0};
    CGGradientRef glowGrad = CGGradientCreateWithColorComponents(cs, glowComps, glowLocs, 3);
    CGPoint center = CGPointMake(s * 0.50, s * 0.50);
    CGContextDrawRadialGradient(ctx, glowGrad, center, 0, center, rect.size.width * 0.48, 0);
    CGGradientRelease(glowGrad);

    // Subtle secondary counter-orbit ring
    CGContextSaveGState(ctx);
    CGContextTranslateCTM(ctx, center.x, center.y);
    CGContextRotateCTM(ctx, 34.0 * M_PI / 180.0);
    CGContextSetRGBStrokeColor(ctx, 0.72, 0.80, 1.0, 0.22);
    CGContextSetLineWidth(ctx, MAX(1.0, s * 0.018));
    CGContextStrokeEllipseInRect(ctx, CGRectMake(-s * 0.285, -s * 0.125, s * 0.57, s * 0.25));
    CGContextRestoreGState(ctx);

    // Primary luminous tilted Orbit ring (-28 degrees)
    CGFloat angle = -28.0 * M_PI / 180.0;
    CGFloat rx = s * 0.315;
    CGFloat ry = s * 0.142;

    CGContextSaveGState(ctx);
    CGContextTranslateCTM(ctx, center.x, center.y);
    CGContextRotateCTM(ctx, angle);
    CGColorRef ringGlow = CGColorCreateGenericRGB(0.55, 0.74, 1.0, 0.65);
    CGContextSetShadowWithColor(ctx, CGSizeZero, s * 0.025, ringGlow);
    CGColorRelease(ringGlow);
    CGContextSetRGBStrokeColor(ctx, 0.90, 0.95, 1.0, 0.92);
    CGContextSetLineWidth(ctx, MAX(1.5, s * 0.032));
    CGContextStrokeEllipseInRect(ctx, CGRectMake(-rx, -ry, rx * 2.0, ry * 2.0));
    CGContextRestoreGState(ctx);

    // Radiant central core sphere
    CGFloat coreR = s * 0.138;
    CGContextSaveGState(ctx);
    CGColorRef coreGlow = CGColorCreateGenericRGB(0.68, 0.80, 1.0, 0.88);
    CGContextSetShadowWithColor(ctx, CGSizeZero, s * 0.048, coreGlow);
    CGColorRelease(coreGlow);
    CGFloat coreComps[] = {
        1.0,  1.0,  1.0,  1.0,
        0.80, 0.88, 1.0,  1.0,
        0.48, 0.54, 0.98, 1.0,
    };
    CGFloat coreLocs[] = {0.0, 0.52, 1.0};
    CGGradientRef coreGrad = CGGradientCreateWithColorComponents(cs, coreComps, coreLocs, 3);
    CGContextAddEllipseInRect(ctx, CGRectMake(center.x - coreR, center.y - coreR, coreR * 2.0, coreR * 2.0));
    CGContextClip(ctx);
    CGContextDrawRadialGradient(
        ctx, coreGrad,
        CGPointMake(center.x - coreR * 0.25, center.y + coreR * 0.28), coreR * 0.08,
        center, coreR,
        kCGGradientDrawsBeforeStartLocation | kCGGradientDrawsAfterEndLocation
    );
    CGGradientRelease(coreGrad);
    CGContextRestoreGState(ctx);

    // Orbiting Agent Satellite #1 (bright sky-cyan on upper-right arc of primary ring)
    CGFloat t1 = 0.22 * M_PI;
    CGFloat x1Local = rx * cos(t1);
    CGFloat y1Local = ry * sin(t1);
    CGPoint sat1 = CGPointMake(
        center.x + x1Local * cos(angle) - y1Local * sin(angle),
        center.y + x1Local * sin(angle) + y1Local * cos(angle)
    );
    CGFloat sat1R = s * 0.056;
    CGContextSaveGState(ctx);
    CGColorRef sat1Glow = CGColorCreateGenericRGB(0.35, 0.88, 1.0, 0.95);
    CGContextSetShadowWithColor(ctx, CGSizeZero, s * 0.036, sat1Glow);
    CGColorRelease(sat1Glow);
    CGContextSetRGBFillColor(ctx, 0.52, 0.94, 1.0, 1.0);
    CGContextFillEllipseInRect(ctx, CGRectMake(sat1.x - sat1R, sat1.y - sat1R, sat1R * 2.0, sat1R * 2.0));
    CGContextRestoreGState(ctx);

    // Orbiting Agent Satellite #2 (luminous violet-white on lower-left arc)
    CGFloat t2 = 1.18 * M_PI;
    CGFloat x2Local = rx * cos(t2);
    CGFloat y2Local = ry * sin(t2);
    CGPoint sat2 = CGPointMake(
        center.x + x2Local * cos(angle) - y2Local * sin(angle),
        center.y + x2Local * sin(angle) + y2Local * cos(angle)
    );
    CGFloat sat2R = s * 0.042;
    CGContextSaveGState(ctx);
    CGColorRef sat2Glow = CGColorCreateGenericRGB(0.80, 0.72, 1.0, 0.90);
    CGContextSetShadowWithColor(ctx, CGSizeZero, s * 0.028, sat2Glow);
    CGColorRelease(sat2Glow);
    CGContextSetRGBFillColor(ctx, 0.94, 0.92, 1.0, 0.98);
    CGContextFillEllipseInRect(ctx, CGRectMake(sat2.x - sat2R, sat2.y - sat2R, sat2R * 2.0, sat2R * 2.0));
    CGContextRestoreGState(ctx);

    CGColorSpaceRelease(cs);

    // Crisp inner rim highlight
    CGContextSetRGBStrokeColor(ctx, 1.0, 1.0, 1.0, 0.22);
    CGContextSetLineWidth(ctx, MAX(1.0, s * 0.014));
    CGContextAddPath(ctx, clipPath);
    CGContextStrokePath(ctx);

    CGContextRestoreGState(ctx);
    CGPathRelease(clipPath);
    [NSGraphicsContext restoreGraphicsState];

    return [rep representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc < 2) {
            fprintf(stderr, "Usage: generate-icon <output-iconset-dir>\n");
            return 1;
        }
        NSString *outDir = [NSString stringWithUTF8String:argv[1]];
        NSFileManager *fm = [NSFileManager defaultManager];
        [fm removeItemAtPath:outDir error:nil];
        NSError *err = nil;
        if (![fm createDirectoryAtPath:outDir withIntermediateDirectories:YES attributes:nil error:&err]) {
            fprintf(stderr, "Failed to create iconset dir: %s\n", err.localizedDescription.UTF8String);
            return 1;
        }

        NSDictionary<NSString *, NSNumber *> *specs = @{
            @"icon_16x16.png": @16,
            @"icon_16x16@2x.png": @32,
            @"icon_32x32.png": @32,
            @"icon_32x32@2x.png": @64,
            @"icon_128x128.png": @128,
            @"icon_128x128@2x.png": @256,
            @"icon_256x256.png": @256,
            @"icon_256x256@2x.png": @512,
            @"icon_512x512.png": @512,
            @"icon_512x512@2x.png": @1024,
        };

        for (NSString *name in specs) {
            NSData *png = RenderOrbitIconPNG(specs[name].integerValue);
            if (!png) {
                fprintf(stderr, "Failed to render %s\n", name.UTF8String);
                return 1;
            }
            NSString *dest = [outDir stringByAppendingPathComponent:name];
            if (![png writeToFile:dest atomically:YES]) {
                fprintf(stderr, "Failed to write %s\n", dest.UTF8String);
                return 1;
            }
        }
        printf("Generated Orbit iconset at %s\n", outDir.UTF8String);
    }
    return 0;
}
