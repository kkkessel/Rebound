#pragma once
// Public arm64 iOS ABI declarations used by Rebound. Runtime methods reside in the system frameworks.
typedef _Bool BOOL;
#define YES __objc_yes
#define NO __objc_no
#define nil ((id)0)
#define NULL ((void *)0)
typedef long NSInteger;
typedef unsigned long NSUInteger;
typedef double NSTimeInterval;
typedef struct _NSRange { NSUInteger location, length; } NSRange;
#define NSNotFound __LONG_MAX__
typedef struct __CFDictionary const *CFDictionaryRef;
typedef struct __CFURL const *CFURLRef;
typedef struct __CFString const *CFStringRef;
@class NSString, NSArray, NSDictionary, NSData, NSError, NSURL, NSCharacterSet, NSNumber, NSURLSessionTask;
@protocol NSObject
- (BOOL)isEqual:(id)object;
- (BOOL)isKindOfClass:(Class)cls;
@end
__attribute__((objc_root_class))
@interface NSObject <NSObject> { Class isa; }
+ (Class)class;
+ (instancetype)new;
+ (instancetype)alloc;
- (instancetype)init;
- (id)mutableCopy;
@end
typedef struct { unsigned long state; id __unsafe_unretained *itemsPtr; unsigned long *mutationsPtr; unsigned long extra[5]; } NSFastEnumerationState;
@protocol NSFastEnumeration
- (NSUInteger)countByEnumeratingWithState:(NSFastEnumerationState *)s objects:(id __unsafe_unretained [])objects count:(NSUInteger)count;
@end
@interface NSString : NSObject
@property(readonly) NSUInteger length;
@property(readonly,copy) NSString *lowercaseString;
- (NSString *)stringByTrimmingCharactersInSet:(NSCharacterSet *)characters;
- (BOOL)isEqualToString:(NSString *)other;
- (BOOL)hasSuffix:(NSString *)suffix;
- (NSRange)rangeOfCharacterFromSet:(NSCharacterSet *)set;
+ (instancetype)stringWithFormat:(NSString *)format, ... __attribute__((format(__NSString__,1,2)));
- (instancetype)initWithData:(NSData *)data encoding:(NSUInteger)encoding;
- (NSString *)stringByAppendingString:(NSString *)other;
- (NSData *)dataUsingEncoding:(NSUInteger)encoding;
@end
@interface NSMutableString : NSString
+ (instancetype)stringWithCapacity:(NSUInteger)capacity;
- (void)appendFormat:(NSString *)format, ... __attribute__((format(__NSString__,1,2)));
@end
enum { NSUTF8StringEncoding = 4 };
@interface NSCharacterSet : NSObject
+ (NSCharacterSet *)whitespaceAndNewlineCharacterSet;
+ (NSCharacterSet *)characterSetWithCharactersInString:(NSString *)string;
@property(readonly,copy) NSCharacterSet *invertedSet;
@end
@interface NSArray<__covariant ObjectType> : NSObject <NSFastEnumeration>
@property(readonly) NSUInteger count;
@property(readonly) ObjectType firstObject;
+ (instancetype)array;
+ (instancetype)arrayWithObjects:(const id [])objects count:(NSUInteger)cnt;
- (BOOL)containsObject:(ObjectType)obj;
- (ObjectType)objectAtIndexedSubscript:(NSUInteger)idx;
@end
@interface NSMutableArray<ObjectType> : NSArray<ObjectType>
- (void)addObject:(ObjectType)val;
@end
@interface NSDictionary<__covariant KeyType, __covariant ObjectType> : NSObject <NSFastEnumeration>
+ (instancetype)dictionary;
+ (instancetype)dictionaryWithObjects:(const id [])objects forKeys:(const id [])keys count:(NSUInteger)cnt;
@property(readonly) NSUInteger count;
@property(readonly,copy) NSArray<ObjectType> *allValues;
- (ObjectType)objectForKeyedSubscript:(KeyType)key;
@end
@interface NSMutableDictionary<KeyType,ObjectType> : NSDictionary<KeyType,ObjectType>
- (void)setObject:(ObjectType)obj forKeyedSubscript:(KeyType)key;
- (void)removeObjectForKey:(KeyType)key;
- (void)removeAllObjects;
@end
@interface NSNumber : NSObject
+ (NSNumber *)numberWithInt:(int)value;
+ (NSNumber *)numberWithBool:(BOOL)value;
+ (NSNumber *)numberWithLongLong:(long long)value;
+ (NSNumber *)numberWithInteger:(NSInteger)value;
@property(readonly) NSInteger integerValue;
@property(readonly) BOOL boolValue;
@property(readonly) long long longLongValue;
@end
@interface NSUserDefaults : NSObject
+ (NSUserDefaults *)standardUserDefaults;
- (BOOL)boolForKey:(NSString *)key;
- (void)setBool:(BOOL)value forKey:(NSString *)key;
- (void)removeObjectForKey:(NSString *)key;
- (void)setObject:(id)object forKey:(NSString *)key;
- (id)objectForKey:(NSString *)key;
- (NSString *)stringForKey:(NSString *)key;
@end
@interface NSURL : NSObject
+ (instancetype)URLWithString:(NSString *)s;
@property(readonly,copy) NSString *absoluteString, *path, *scheme, *host;
@property(readonly,copy) NSURL *URLByDeletingLastPathComponent, *URLByResolvingSymlinksInPath;
@property(readonly,getter=isFileURL) BOOL fileURL;
@end
@interface NSBundle : NSObject
+ (NSBundle *)mainBundle;
- (id)objectForInfoDictionaryKey:(NSString *)key;
- (NSURL *)URLForResource:(NSString *)name withExtension:(NSString *)ext subdirectory:(NSString *)subpath;
@end
@interface NSData : NSObject
@property(readonly) NSUInteger length;
@end
@interface NSError : NSObject
@property(readonly) NSInteger code;
@end
enum { NSURLErrorCancelled = -999, NSURLErrorNotConnectedToInternet = -1009, NSURLRequestReloadIgnoringLocalCacheData = 1 };
@interface NSDate : NSObject
+ (instancetype)date;
@property(readonly) NSTimeInterval timeIntervalSince1970;
@end
@interface NSURLRequest : NSObject
+ (instancetype)requestWithURL:(NSURL *)url;
@property(readonly,copy) NSURL *URL;
@end
@interface NSURLResponse : NSObject @end
@interface NSHTTPURLResponse : NSURLResponse
@property(readonly) NSInteger statusCode;
@end
@interface NSJSONSerialization : NSObject
+ (id)JSONObjectWithData:(NSData *)data options:(NSUInteger)opt error:(NSError **)error;
+ (NSData *)dataWithJSONObject:(id)object options:(NSUInteger)opt error:(NSError **)error;
@end
@interface NSOperationQueue : NSObject
+ (NSOperationQueue *)mainQueue;
- (void)addOperationWithBlock:(void (^)(void))block;
@end
@class NSURLCache, NSHTTPCookieStorage, NSURLCredentialStorage;
@interface NSURLSessionConfiguration : NSObject
+ (NSURLSessionConfiguration *)ephemeralSessionConfiguration;
@property NSTimeInterval timeoutIntervalForRequest, timeoutIntervalForResource;
@property NSUInteger requestCachePolicy;
@property(retain) NSURLCache *URLCache;
@property(retain) NSHTTPCookieStorage *HTTPCookieStorage;
@property(retain) NSURLCredentialStorage *URLCredentialStorage;
@end
@interface NSURLSessionTask : NSObject
- (void)cancel;
- (void)resume;
@end
@interface NSURLSessionDataTask : NSURLSessionTask @end
@interface NSURLSessionWebSocketMessage : NSObject
@property(readonly,copy) NSString *string;
@end
@interface NSURLSessionWebSocketTask : NSURLSessionTask
- (void)receiveMessageWithCompletionHandler:(void (^)(NSURLSessionWebSocketMessage *, NSError *))handler;
@end
@protocol NSURLSessionDelegate <NSObject> @end
@protocol NSURLSessionTaskDelegate <NSURLSessionDelegate> @end
typedef void (^RBDataCompletion)(NSData *, NSURLResponse *, NSError *);
@interface NSURLSession : NSObject
+ (NSURLSession *)sharedSession;
+ (NSURLSession *)sessionWithConfiguration:(NSURLSessionConfiguration *)config delegate:(id<NSURLSessionDelegate>)delegate delegateQueue:(NSOperationQueue *)queue;
- (NSURLSessionWebSocketTask *)webSocketTaskWithURL:(NSURL *)url;
- (NSURLSessionDataTask *)dataTaskWithRequest:(NSURLRequest *)request completionHandler:(RBDataCompletion)handler;
- (NSURLSessionDataTask *)dataTaskWithURL:(NSURL *)url completionHandler:(RBDataCompletion)handler;
@end
