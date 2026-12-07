#pragma once
#import <Foundation/Foundation.h>
typedef struct CGPoint {double x,y;} CGPoint;
typedef struct CGSize {double width,height;} CGSize;
typedef struct CGRect {CGPoint origin; CGSize size;} CGRect;
extern const CGRect CGRectZero;
typedef NSInteger UIStatusBarStyle;
typedef NSInteger UIUserInterfaceStyle;
enum { UIStatusBarStyleLightContent=1, UIStatusBarStyleDarkContent=3, UIUserInterfaceStyleDark=2, UIScrollViewContentInsetAdjustmentNever=2 };
@interface UIResponder : NSObject @end
@interface UIColor : NSObject
+ (UIColor *)systemBackgroundColor;
@end
@interface UITraitCollection : NSObject
@property(readonly) UIUserInterfaceStyle userInterfaceStyle;
@end
@interface UILayoutGuide : NSObject
@property(readonly) CGRect layoutFrame;
@end
@interface UIView : UIResponder
- (instancetype)initWithFrame:(CGRect)frame;
@property CGRect frame;
@property BOOL opaque;
@property(retain) UIColor *backgroundColor;
@property(readonly) UILayoutGuide *safeAreaLayoutGuide;
@property UIUserInterfaceStyle overrideUserInterfaceStyle;
- (void)addSubview:(UIView *)view;
@end
@interface UIViewController : UIResponder
@property(retain) UIView *view;
@property(readonly) UITraitCollection *traitCollection;
- (BOOL)prefersStatusBarHidden;
- (UIStatusBarStyle)preferredStatusBarStyle;
- (void)viewDidLayoutSubviews;
- (void)traitCollectionDidChange:(UITraitCollection *)previousTraitCollection;
- (void)setNeedsStatusBarAppearanceUpdate;
@end
@interface UIScrollView : UIView
@property NSInteger contentInsetAdjustmentBehavior;
@end
@interface UIScreen : NSObject
+ (UIScreen *)mainScreen;
@property(readonly) CGRect bounds;
@end
@interface UIWindow : UIView
@property(retain) UIViewController *rootViewController;
- (void)makeKeyAndVisible;
@end
@interface UIApplication : UIResponder
+ (UIApplication *)sharedApplication;
- (void)openURL:(NSURL *)url options:(NSDictionary *)options completionHandler:(void (^)(BOOL))completion;
@end
@protocol UIApplicationDelegate <NSObject>
@optional
@property(retain,nonatomic) UIWindow *window;
- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions;
- (void)applicationDidBecomeActive:(UIApplication *)application;
- (void)applicationWillResignActive:(UIApplication *)application;
@end
extern int UIApplicationMain(int argc,char **argv,NSString *principalClassName,NSString *delegateClassName);
