#pragma once
#import <Foundation/Foundation.h>
typedef int OSStatus;
extern const CFStringRef kSecClass,kSecClassGenericPassword,kSecAttrService,kSecAttrAccount;
extern OSStatus SecItemDelete(CFDictionaryRef query);
enum {errSecSuccess=0,errSecItemNotFound=-25300};
