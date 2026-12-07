#pragma once
#import <UIKit/UIKit.h>
typedef NSInteger WKNavigationActionPolicy;
typedef NSInteger WKNavigationType;
enum { WKNavigationActionPolicyCancel=0, WKNavigationActionPolicyAllow=1, WKNavigationTypeLinkActivated=0 };
@class WKWebView, WKScriptMessage, WKUserContentController, WKNavigationAction, WKNavigation;
@protocol WKNavigationDelegate <NSObject>
@optional
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView;
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))handler;
@end
@protocol WKScriptMessageHandler <NSObject>
- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message;
@end
@interface WKWebsiteDataStore : NSObject
+ (WKWebsiteDataStore *)nonPersistentDataStore;
@end
@interface WKUserContentController : NSObject
- (void)addScriptMessageHandler:(id<WKScriptMessageHandler>)handler name:(NSString *)name;
@end
@interface WKWebViewConfiguration : NSObject
@property(retain) WKWebsiteDataStore *websiteDataStore;
@property(retain) WKUserContentController *userContentController;
@end
@interface WKWebView : UIView
- (instancetype)initWithFrame:(CGRect)frame configuration:(WKWebViewConfiguration *)configuration;
@property(weak) id<WKNavigationDelegate> navigationDelegate;
@property(readonly) UIScrollView *scrollView;
@property(readonly,copy) NSURL *URL;
- (WKNavigation *)loadFileURL:(NSURL *)url allowingReadAccessToURL:(NSURL *)readAccess;
- (void)evaluateJavaScript:(NSString *)source completionHandler:(void (^)(id,NSError *))handler;
@end
@interface WKFrameInfo : NSObject
@property(readonly,getter=isMainFrame) BOOL mainFrame;
@property(readonly,copy) NSURLRequest *request;
@end
@interface WKNavigationAction : NSObject
@property(readonly) WKFrameInfo *targetFrame,*sourceFrame;
@property(readonly,copy) NSURLRequest *request;
@property(readonly) WKNavigationType navigationType;
@end
@interface WKScriptMessage : NSObject
@property(readonly,weak) WKWebView *webView;
@property(readonly) WKFrameInfo *frameInfo;
@property(readonly,copy) id body;
@end
