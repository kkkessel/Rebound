#pragma once
#import <Foundation/Foundation.h>
typedef unsigned int SystemSoundID;
extern int AudioServicesCreateSystemSoundID(CFURLRef url,SystemSoundID *sound);
extern void AudioServicesPlaySystemSound(SystemSoundID sound);
