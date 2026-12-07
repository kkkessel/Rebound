#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>
#import <AudioToolbox/AudioToolbox.h>
#import <Security/Security.h>

static NSString *const ReboundReleaseAPI = @"https://api.github.com/repos/kkkessel/Rebound/releases/latest";
static NSString *const ReboundReleaseDownloads = @"https://github.com/kkkessel/Rebound/releases/download";

static NSString *trimmed(id input) {
    return [input isKindOfClass:NSString.class] ?
        [input stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet] : @"";
}

static NSURL *telegramWalletLink(NSURL *url) {
    if (![url.absoluteString isEqualToString:@"https://t.me/walt"]) return nil;
    return [NSURL URLWithString:@"tg://resolve?domain=walt"];
}

static void removeLegacyWaltConnection(void) {
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    if ([defaults boolForKey:@"waltAgentCredentialsRemoved"]) return;
    [defaults removeObjectForKey:@"waltMCPEndpoint"];
    BOOL complete = YES;
    for (NSString *account in @[@"session", @"authorization"]) {
        NSDictionary *query = @{(__bridge id)kSecClass:(__bridge id)kSecClassGenericPassword,
                                (__bridge id)kSecAttrService:@"Rebound.Walt",
                                (__bridge id)kSecAttrAccount:account};
        OSStatus status = SecItemDelete((__bridge CFDictionaryRef)query);
        if (status != errSecSuccess && status != errSecItemNotFound) complete = NO;
    }
    if (complete) [defaults setBool:YES forKey:@"waltAgentCredentialsRemoved"];
}

@interface ReboundScreen : UIViewController
@property (strong) WKWebView *market;
@end

@implementation ReboundScreen
- (BOOL)prefersStatusBarHidden { return NO; }
- (UIStatusBarStyle)preferredStatusBarStyle {
    return self.traitCollection.userInterfaceStyle == UIUserInterfaceStyleDark ?
        UIStatusBarStyleLightContent : UIStatusBarStyleDarkContent;
}
- (void)viewDidLayoutSubviews {
    [super viewDidLayoutSubviews];
    self.market.frame = self.view.safeAreaLayoutGuide.layoutFrame;
}
- (void)traitCollectionDidChange:(UITraitCollection *)previousTraitCollection {
    [super traitCollectionDidChange:previousTraitCollection];
    [self setNeedsStatusBarAppearanceUpdate];
}
@end

@interface ReboundDelegate : UIResponder <UIApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate, NSURLSessionTaskDelegate>
@property (strong, nonatomic) UIWindow *window;
@property (strong) WKWebView *webView;
@property (strong) NSURL *indexURL;
@property (strong) NSURLSession *session;
@property BOOL ready;
@property (strong) NSURLSessionDataTask *updateCheck;
@property NSUInteger updateGeneration;
@property (strong) NSURLSessionWebSocketTask *stream;
@property BOOL paused;
@property (strong) NSURLSessionWebSocketTask *chartStream;
@property (strong) NSURLSessionDataTask *chartHistory;
@property (copy) NSDictionary *chartSelection;
@property (strong) NSMutableDictionary<NSNumber *, NSURLSessionDataTask *> *snapshots;
@property (copy) NSArray *markets;
@property SystemSoundID changeTone;
@property SystemSoundID confirmTone;
@end

@implementation ReboundDelegate

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions {
    removeLegacyWaltConnection();
    self.changeTone = [self loadTone:@"change"];
    self.confirmTone = [self loadTone:@"confirm"];
    NSURLSessionConfiguration *network = NSURLSessionConfiguration.ephemeralSessionConfiguration;
    network.timeoutIntervalForRequest = 12;
    network.timeoutIntervalForResource = 20;
    network.requestCachePolicy = NSURLRequestReloadIgnoringLocalCacheData;
    network.URLCache = nil;
    network.HTTPCookieStorage = nil;
    network.URLCredentialStorage = nil;
    self.session = [NSURLSession sessionWithConfiguration:network delegate:self delegateQueue:NSOperationQueue.mainQueue];

    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    [config.userContentController addScriptMessageHandler:self name:@"rebound"];
    self.webView = [[WKWebView alloc] initWithFrame:CGRectZero configuration:config];
    self.webView.navigationDelegate = self;
    self.webView.scrollView.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;
    self.webView.opaque = NO;
    self.webView.backgroundColor = UIColor.systemBackgroundColor;
    ReboundScreen *screen = [ReboundScreen new];
    screen.view.backgroundColor = UIColor.systemBackgroundColor;
    screen.market = self.webView;
    [screen.view addSubview:self.webView];
    self.window = [[UIWindow alloc] initWithFrame:UIScreen.mainScreen.bounds];
    self.window.backgroundColor = UIColor.systemBackgroundColor;
    self.window.rootViewController = screen;
    [self applyTheme:[NSUserDefaults.standardUserDefaults stringForKey:@"appearance"]];
    [self.window makeKeyAndVisible];
    self.indexURL = [NSBundle.mainBundle URLForResource:@"index" withExtension:@"html" subdirectory:@"Web"];
    [self loadInterface];
    return YES;
}

- (SystemSoundID)loadTone:(NSString *)name {
    NSURL *url = [NSBundle.mainBundle URLForResource:name withExtension:@"wav" subdirectory:@"Web"];
    SystemSoundID sound = 0;
    if (url) AudioServicesCreateSystemSoundID((__bridge CFURLRef)url, &sound);
    return sound;
}

- (NSArray *)validatedMarkets:(id)list {
    if (![list isKindOfClass:NSArray.class] || ![list count] || [list count] > 12) return nil;
    NSCharacterSet *invalid = [NSCharacterSet characterSetWithCharactersInString:@"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"].invertedSet;
    NSMutableArray *validated = [NSMutableArray array];
    for (id item in list) {
        if (![item isKindOfClass:NSString.class]) return nil;
        NSString *symbol = item;
        if (symbol.length <= 4 || symbol.length > 32 || ![symbol hasSuffix:@"USDT"] ||
            [symbol rangeOfCharacterFromSet:invalid].location != NSNotFound || [validated containsObject:symbol]) return nil;
        [validated addObject:symbol];
    }
    return validated;
}

- (BOOL)validChart:(NSDictionary *)input {
    NSString *symbol = trimmed(input[@"symbol"]), *period = trimmed(input[@"period"]);
    return !self.paused && [self.markets containsObject:symbol] &&
        [@[@"1m",@"5m",@"15m",@"1h",@"4h",@"1d",@"1w"] containsObject:period];
}

- (void)subscribeChart:(NSDictionary *)input {
    if (![self validChart:input] || ![input[@"generation"] isKindOfClass:NSNumber.class]) return;
    [self.chartStream cancel]; self.chartStream = nil;
    [self.chartHistory cancel]; self.chartHistory = nil;
    self.chartSelection = input;
    NSString *symbol = input[@"symbol"], *period = input[@"period"];
    // The multiplexed scanner already owns all selected five-minute streams.
    if (![period isEqualToString:@"5m"]) {
        NSString *socket = [NSString stringWithFormat:@"wss://fstream.binance.com/market/stream?streams=%@@kline_%@",symbol.lowercaseString,period];
        self.chartStream = [NSURLSession.sharedSession webSocketTaskWithURL:[NSURL URLWithString:socket]];
        [self.chartStream resume]; [self receiveTick:self.chartStream];
    }
}

- (void)cancelSnapshots {
    for (NSURLSessionDataTask *task in self.snapshots.allValues) [task cancel];
    [self.snapshots removeAllObjects];
}

- (void)chartSnapshot:(NSDictionary *)input {
    NSNumber *key = input[@"requestId"];
    if (![self validChart:input] || ![key isKindOfClass:NSNumber.class] || key.longLongValue <= 0) return;
    NSInteger limit = [input[@"limit"] integerValue];
    if (limit < 1 || limit > 300) return;
    if (!self.snapshots) self.snapshots = [NSMutableDictionary dictionary];
    [self.snapshots[key] cancel];
    NSString *address = [NSString stringWithFormat:@"https://fapi.binance.com/fapi/v1/klines?symbol=%@&interval=%@&limit=%ld",
                         input[@"symbol"],input[@"period"],(long)limit];
    __block NSURLSessionDataTask *task;
    task = [self.session dataTaskWithURL:[NSURL URLWithString:address] completionHandler:^(NSData *data, NSURLResponse *res, NSError *error) {
        if (self.snapshots[key] != task) { task = nil; return; }
        [self.snapshots removeObjectForKey:key];
        task = nil;
        if (self.paused) return;
        id rows = !error && [(NSHTTPURLResponse *)res statusCode] == 200 && data ?
            [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
        [self emit:@"chartSnapshot" value:@{@"requestId":key,@"symbol":input[@"symbol"],@"period":input[@"period"],
              @"rows":[rows isKindOfClass:NSArray.class] ? rows : @[]}];
    }];
    self.snapshots[key] = task;
    [task resume];
}

- (void)selectChart:(NSDictionary *)input {
    if (![self validChart:input] || ![input[@"generation"] isKindOfClass:NSNumber.class]) return;
    [self subscribeChart:input];
    NSString *symbol = input[@"symbol"], *period = input[@"period"];
    NSString *address = [NSString stringWithFormat:@"https://fapi.binance.com/fapi/v1/klines?symbol=%@&interval=%@&limit=160",symbol,period];
    self.chartHistory = [self.session dataTaskWithRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:address]]
        completionHandler:^(NSData *data, NSURLResponse *res, NSError *error) {
            if (self.chartSelection != input || self.paused) return;
            id rows = !error && [(NSHTTPURLResponse *)res statusCode] == 200 && data ?
                [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
            [self emit:@"chartHistory" value:@{@"generation":input[@"generation"],@"offline":@(error.code == NSURLErrorNotConnectedToInternet),
                @"fetchedAt":@((long long)(NSDate.date.timeIntervalSince1970 * 1000)),
                @"rows":[rows isKindOfClass:NSArray.class] ? rows : @[]}];
        }];
    [self.chartHistory resume];
}

- (void)loadNews {
    NSURL *url = [NSURL URLWithString:@"https://www.coindesk.com/arc/outboundfeeds/rss"];
    [[self.session dataTaskWithRequest:[NSURLRequest requestWithURL:url] completionHandler:^(NSData *data, NSURLResponse *res, NSError *error) {
        NSString *xml = !error && [(NSHTTPURLResponse *)res statusCode] == 200 && data.length < 1500000 ?
            [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil;
        [self emit:@"news" value:@{@"xml":xml ?: @""}];
    }] resume];
}

- (void)translate:(NSDictionary *)input {
    NSString *source = trimmed(input[@"source"]);
    NSString *encoded = trimmed(input[@"encoded"]);
    if (!source.length || !encoded.length || encoded.length > 2000 ||
        [encoded rangeOfCharacterFromSet:[NSCharacterSet characterSetWithCharactersInString:@"&?#"]].location != NSNotFound) return;
    NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
    NSDictionary *saved = [defaults objectForKey:@"translatedNewsParts"];
    NSString *cached = saved[source];
    if (cached) {
        [self emit:@"translation" value:@{@"source":source,@"text":cached}]; return;
    }
    NSString *address = [@"https://api.mymemory.translated.net/get?langpair=en%7Cru&q=" stringByAppendingString:encoded];
    [[self.session dataTaskWithRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:address]] completionHandler:^(NSData *data, NSURLResponse *res, NSError *error) {
        NSDictionary *json = data && !error && [(NSHTTPURLResponse *)res statusCode] == 200 ?
            [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
        NSString *text = @"";
        if ([json isKindOfClass:NSDictionary.class] && [json[@"responseStatus"] integerValue] == 200 &&
            [json[@"responseData"] isKindOfClass:NSDictionary.class]) text = trimmed(json[@"responseData"][@"translatedText"]);
        if (text.length) {
            NSDictionary *previous = [defaults objectForKey:@"translatedNewsParts"];
            NSMutableDictionary *cache = previous && previous.count < 150 ? [previous mutableCopy] : [NSMutableDictionary dictionary];
            cache[source] = text; [defaults setObject:cache forKey:@"translatedNewsParts"];
        }
        [self emit:@"translation" value:@{@"source":source,@"text":text}];
    }] resume];
}

- (void)newsPrices:(NSDictionary *)input {
    NSString *symbol = trimmed(input[@"symbol"]);
    if (![self.markets containsObject:symbol] ||
        ![input[@"start"] isKindOfClass:NSNumber.class]) return;
    NSInteger start = [input[@"start"] integerValue];
    NSInteger now = (NSInteger)([NSDate date].timeIntervalSince1970 * 1000);
    if (start % 60000 || start < now - 8L*86400000 || start > now+60000) return;
    NSString *address = [NSString stringWithFormat:@"https://fapi.binance.com/fapi/v1/klines?symbol=%@&interval=1m&startTime=%ld&endTime=%ld&limit=60", symbol,(long)start,(long)(start+3600000-1)];
    [[self.session dataTaskWithRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:address]] completionHandler:^(NSData *data, NSURLResponse *res, NSError *error) {
        id rows = data && !error && [(NSHTTPURLResponse *)res statusCode] == 200 ?
            [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
        [self emit:@"newsPrices" value:@{@"start":@(start),@"symbol":symbol,@"rows":[rows isKindOfClass:NSArray.class] ? rows : @[]}];
    }] resume];
}

- (void)applyTheme:(NSString *)theme {
    self.window.overrideUserInterfaceStyle = [theme isEqualToString:@"dark"] ? 2 : [theme isEqualToString:@"light"] ? 1 : 0;
    [self.window.rootViewController setNeedsStatusBarAppearanceUpdate];
}

- (void)receiveTick:(NSURLSessionWebSocketTask *)task {
    [task receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage *msg, NSError *error) {
        [[NSOperationQueue mainQueue] addOperationWithBlock:^{
            BOOL chart = task == self.chartStream;
            if (!chart && task != self.stream) return;
            if (error || !msg.string) {
                [task cancel];
                if (chart) self.chartStream = nil; else self.stream = nil;
                if (chart) [self emit:@"chartEnd" value:@{@"generation":self.chartSelection[@"generation"],@"offline":@(error.code == NSURLErrorNotConnectedToInternet)}];
                else [self emit:@"streamEnd" value:@{@"offline":@(error.code == NSURLErrorNotConnectedToInternet)}];
                return;
            }
            NSData *data = [msg.string dataUsingEncoding:NSUTF8StringEncoding];
            id packet = [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL];
            if ([packet isKindOfClass:NSDictionary.class]) {
                if (chart) [self emit:@"chartTick" value:@{@"generation":self.chartSelection[@"generation"],@"packet":packet}];
                else [self emit:@"tick" value:packet];
            }
            [self receiveTick:task];
        }];
    }];
}

- (void)startStream {
    if (self.paused || !self.ready) return;
    [self.stream cancel];
    NSMutableString *endpoint = [NSMutableString stringWithCapacity:320];
    [endpoint appendFormat:@"wss://fstream.binance.com/market/stream?streams="];
    for (NSString *symbol in self.markets) {
        [endpoint appendFormat:@"%@%@@kline_5m", [symbol isEqualToString:self.markets.firstObject] ? @"" : @"/", symbol.lowercaseString];
    }
    self.stream = [NSURLSession.sharedSession webSocketTaskWithURL:[NSURL URLWithString:endpoint]];
    [self.stream resume]; [self receiveTick:self.stream];
}

- (void)history:(NSDictionary *)input {
    NSString *symbol = trimmed(input[@"symbol"]);
    if (![self.markets containsObject:symbol] || ![input[@"until"] isKindOfClass:NSNumber.class]) return;
    NSInteger until = [input[@"until"] integerValue];
    if (until <= 0 || until % 300000 != 0) return;
    NSString *address = [NSString stringWithFormat:@"https://fapi.binance.com/fapi/v1/klines?symbol=%@&interval=5m&limit=64&endTime=%ld",symbol,(long)(until-1)];
    NSURLRequest *req = [NSURLRequest requestWithURL:[NSURL URLWithString:address]];
    [[self.session dataTaskWithRequest:req completionHandler:^(NSData *data, NSURLResponse *res, NSError *error) {
        id rows = !error && [(NSHTTPURLResponse *)res statusCode] == 200 && data ?
            [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
        [self emit:@"history" value:@{@"symbol":symbol,@"until":@(until),@"rows":[rows isKindOfClass:NSArray.class] ? rows : @[]}];
    }] resume];
}

- (void)loadInterface {
    self.ready = NO;
    self.updateGeneration++;
    [self.updateCheck cancel]; self.updateCheck = nil;
    [self cancelSnapshots]; [self.chartStream cancel]; self.chartStream = nil;
    [self.chartHistory cancel]; self.chartHistory = nil; self.chartSelection = nil;
    if (self.indexURL) [self.webView loadFileURL:self.indexURL allowingReadAccessToURL:self.indexURL.URLByDeletingLastPathComponent];
}

- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView {
    [self loadInterface];
}

- (BOOL)isInterfaceURL:(NSURL *)url {
    if (!url.isFileURL || !self.indexURL) return NO;
    if ([url.path isEqualToString:self.indexURL.path]) return YES;
    return [url.URLByResolvingSymlinksInPath.path isEqualToString:self.indexURL.URLByResolvingSymlinksInPath.path];
}

- (void)openTelegram:(NSURL *)webURL completion:(void (^)(BOOL))completion {
    UIApplication *app = UIApplication.sharedApplication;
    NSURL *appURL = telegramWalletLink(webURL);
    if (!appURL) { completion(NO); return; }
    [app openURL:appURL options:@{} completionHandler:^(BOOL opened) {
        if (opened) completion(YES);
        else [app openURL:webURL options:@{} completionHandler:completion];
    }];
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action decisionHandler:(void (^)(WKNavigationActionPolicy))handler {
    NSURL *url = action.request.URL;
    BOOL internal = action.targetFrame.isMainFrame && [self isInterfaceURL:url];
    handler(internal ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
    if (!internal && action.navigationType == WKNavigationTypeLinkActivated && action.sourceFrame.isMainFrame &&
        [self isInterfaceURL:webView.URL] && telegramWalletLink(url)) {
        [self openTelegram:url completion:^(BOOL opened) {
            if (!opened) [self emit:@"waltTelegramFailed" value:@{}];
        }];
    }
}

- (void)emit:(NSString *)type value:(NSDictionary *)value {
    if (!self.ready) return;
    NSData *data = [NSJSONSerialization dataWithJSONObject:@[type, value] options:0 error:NULL];
    NSString *args = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (args) [self.webView evaluateJavaScript:[NSString stringWithFormat:@"window.reboundEvent.apply(null,%@)", args] completionHandler:nil];
}

- (void)checkForUpdate {
    if (self.updateCheck) return;
    NSUInteger generation = ++self.updateGeneration;
    self.updateCheck = [self.session dataTaskWithURL:[NSURL URLWithString:ReboundReleaseAPI]
                                  completionHandler:^(NSData *data, NSURLResponse *res, NSError *error) {
        if (generation != self.updateGeneration) return;
        self.updateCheck = nil;
        NSInteger status = error ? 0 : [(NSHTTPURLResponse *)res statusCode];
        id release = status == 200 && data.length <= 512000 ?
            [NSJSONSerialization JSONObjectWithData:data options:0 error:NULL] : nil;
        [self emit:@"updateResult" value:@{@"status":@(status),
            @"release":[release isKindOfClass:NSDictionary.class] ? release : @{}}];
    }];
    [self.updateCheck resume];
}

- (void)openUpdate:(NSDictionary *)input {
    NSString *version = trimmed(input[@"version"]);
    NSCharacterSet *invalid = [NSCharacterSet characterSetWithCharactersInString:@"0123456789."].invertedSet;
    if (version.length < 5 || version.length > 26 ||
        [version rangeOfCharacterFromSet:invalid].location != NSNotFound) return;
    NSString *address = [NSString stringWithFormat:@"%@/v%@/Rebound-%@.ipa", ReboundReleaseDownloads, version, version];
    [UIApplication.sharedApplication openURL:[NSURL URLWithString:address] options:@{} completionHandler:^(BOOL opened) {
        if (!opened) [self emit:@"updateDownloadFailed" value:@{}];
    }];
}

- (void)userContentController:(WKUserContentController *)controller didReceiveScriptMessage:(WKScriptMessage *)message {
    NSURL *origin = message.frameInfo.request.URL;
    if (message.webView != self.webView || !message.frameInfo.isMainFrame || ![self isInterfaceURL:origin] || ![message.body isKindOfClass:NSDictionary.class]) return;
    NSDictionary *input = message.body;
    NSString *action = trimmed(input[@"action"]);
    if ([action isEqualToString:@"ready"]) {
        self.ready = YES;
        NSUserDefaults *defaults = NSUserDefaults.standardUserDefaults;
        self.markets = [self validatedMarkets:[defaults objectForKey:@"chartMarkets"]] ?: @[@"BTCUSDT",@"GRAMUSDT"];
        NSString *version = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"];
        [self emit:@"restore" value:@{@"version":version ?: @"3.0.0", @"feedProtocol":@21,@"markets":self.markets, @"selected":[defaults stringForKey:@"chartSymbol"] ?: @"BTCUSDT",
                                      @"items":[defaults objectForKey:@"signalHistory"] ?: @[],
                                      @"quotes":[defaults objectForKey:@"forecastQuotes"] ?: @{}}];
        [self startStream];
        [self emit:@"appearance" value:@{@"theme":[defaults stringForKey:@"appearance"] ?: @"auto"}];
        [self emit:@"sounds" value:@{@"enabled":@(![defaults boolForKey:@"muteSounds"])}];
        return;
    }
    if ([action isEqualToString:@"checkUpdate"]) { [self checkForUpdate]; return; }
    if ([action isEqualToString:@"downloadUpdate"]) { [self openUpdate:input]; return; }
    if ([action isEqualToString:@"markets"]) {
        NSArray *newMarkets = [self validatedMarkets:input[@"symbols"]];
        if (newMarkets && ![newMarkets isEqual:self.markets]) {
            self.markets = newMarkets;
            [NSUserDefaults.standardUserDefaults setObject:newMarkets forKey:@"chartMarkets"];
            [self startStream];
        }
        return;
    }
    if ([action isEqualToString:@"selectedMarket"]) {
        NSString *symbol = trimmed(input[@"symbol"]);
        if ([self.markets containsObject:symbol]) [NSUserDefaults.standardUserDefaults setObject:symbol forKey:@"chartSymbol"];
        return;
    }
    if ([action isEqualToString:@"chartSubscribe"]) { [self subscribeChart:input]; return; }
    if ([action isEqualToString:@"chartUnsubscribe"]) {
        if ([input[@"generation"] isEqual:self.chartSelection[@"generation"]]) {
            [self.chartStream cancel]; self.chartStream = nil; self.chartSelection = nil;
        }
        return;
    }
    if ([action isEqualToString:@"chartSnapshot"]) { [self chartSnapshot:input]; return; }
    if ([action isEqualToString:@"chartCancelSnapshot"]) {
        NSNumber *key = input[@"requestId"];
        if ([key isKindOfClass:NSNumber.class]) { [self.snapshots[key] cancel]; [self.snapshots removeObjectForKey:key]; }
        return;
    }
    if ([action isEqualToString:@"chart"]) { [self selectChart:input]; return; }
    if ([action isEqualToString:@"news"]) { [self loadNews]; return; }
    if ([action isEqualToString:@"translate"]) { [self translate:input]; return; }
    if ([action isEqualToString:@"newsPrices"]) { [self newsPrices:input]; return; }
    if ([action isEqualToString:@"article"]) {
        NSURL *url = [NSURL URLWithString:trimmed(input[@"url"])];
        if ([url.scheme isEqualToString:@"https"] && [url.host.lowercaseString isEqualToString:@"www.coindesk.com"])
            [UIApplication.sharedApplication openURL:url options:@{} completionHandler:nil];
        return;
    }
    if ([action isEqualToString:@"sounds"]) {
        [NSUserDefaults.standardUserDefaults setBool:![input[@"enabled"] boolValue] forKey:@"muteSounds"];
        return;
    }
    if (([action isEqualToString:@"tone"] || [action isEqualToString:@"previewTone"]) && !self.paused) {
        if ([action isEqualToString:@"tone"] && [NSUserDefaults.standardUserDefaults boolForKey:@"muteSounds"]) return;
        SystemSoundID sound = [input[@"kind"] isEqualToString:@"confirm"] ? self.confirmTone : self.changeTone;
        if (sound) AudioServicesPlaySystemSound(sound);
        return;
    }
    if ([action isEqualToString:@"saveSignals"]) { NSArray *items=input[@"items"]; if ([items isKindOfClass:NSArray.class] && items.count<=10) [NSUserDefaults.standardUserDefaults setObject:items forKey:@"signalHistory"]; return; }
    if ([action isEqualToString:@"saveForecastQuotes"]) {
        NSDictionary *quotes = input[@"quotes"];
        if ([quotes isKindOfClass:NSDictionary.class] && quotes.count <= 2048) {
            [NSUserDefaults.standardUserDefaults setObject:quotes forKey:@"forecastQuotes"];
        }
        return;
    }
    if ([action isEqualToString:@"history"]) { [self history:input]; return; }
    if ([action isEqualToString:@"restart"]) { [self startStream]; return; }
    if ([action isEqualToString:@"theme"]) { NSString *t=trimmed(input[@"theme"]); [NSUserDefaults.standardUserDefaults setObject:t forKey:@"appearance"]; [self applyTheme:t]; return; }
}

- (void)applicationDidBecomeActive:(UIApplication *)application {
    self.paused = NO; [self emit:@"resume" value:@{}]; if (!self.stream) [self startStream];
}

- (void)applicationWillResignActive:(UIApplication *)application {
    self.paused = YES; [self cancelSnapshots]; [self.chartHistory cancel]; [self.chartStream cancel]; self.chartStream = nil; [self.stream cancel]; self.stream = nil; [self emit:@"pause" value:@{}];
}
@end

int main(int argc, char **argv) {
    @autoreleasepool { return UIApplicationMain(argc, argv, nil, @"ReboundDelegate"); }
}
