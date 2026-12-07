"""Package a compiled iOS device executable with the project's Web folder for local installation."""
import argparse
import os
import plistlib
import re
import struct
import tempfile
import zipfile
from html.parser import HTMLParser
from pathlib import Path

IOS = Path(__file__).resolve().parents[1]
PREFIX = 'Payload/Rebound.app/'

class LinkedResources(HTMLParser):
    def __init__(self):
        super().__init__()
        self.files = []
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'script' and 'src' in attrs:
            self.files.append(attrs['src'])
        if tag == 'link' and attrs.get('rel') == 'stylesheet':
            self.files.append(attrs['href'])

def validate_binary(data):
    if len(data) < 32:
        raise ValueError('Missing executable')
    magic, cpu, _, kind, count, cmds_size, _, _ = struct.unpack_from('<8I', data)
    if (magic, cpu, kind) != (0xfeedfacf, 0x100000c, 2):
        raise ValueError('Expected arm64 Mach-O device executable')
    pos = 32
    deployment = None
    has_main = False
    dependencies = set()
    for _ in range(count):
        cmd, size = struct.unpack_from('<II', data, pos)
        if size < 8 or pos + size > 32 + cmds_size or pos + size > len(data):
            raise ValueError('Invalid Mach-O load command')
        if cmd == 0x32:
            platform, minimum = struct.unpack_from('<II', data, pos + 8)
            if platform != 2:
                raise ValueError('Expected a device iOS build')
            deployment = minimum
        elif cmd == 0x25:
            deployment = struct.unpack_from('<I', data, pos + 8)[0]
        elif cmd == 0x80000028:
            has_main = True
        elif cmd in (0xc, 0x80000018, 0x8000001f):
            offset = struct.unpack_from('<I', data, pos + 8)[0]
            dependencies.add(data[pos + offset:pos + size].split(b'\0')[0].decode())
        pos += size
    if pos != 32 + cmds_size or not has_main or deployment != 0x0f0000:
        raise ValueError('Expected main entry point and iOS 15.0 deployment target')
    for framework in ('UIKit', 'WebKit', 'Security', 'AudioToolbox'):
        name = '/System/Library/Frameworks/'+framework+'.framework/'+framework
        if name not in dependencies: raise ValueError('Missing '+name)
    for path in dependencies:
        if not path.startswith(('/usr/lib/', '/System/Library/Frameworks/')):
            raise ValueError('Unexpected runtime dependency '+path)
    for marker in (b'ReboundDelegate', b'loadFileURL:allowingReadAccessToURL:', b'chartSnapshot', b'feedProtocol', b'checkUpdate', b'downloadUpdate'):
        if marker not in data: raise ValueError('Missing application entry or bridge marker')

def build(executable, output, bundle_id):
    data = executable.read_bytes()
    validate_binary(data)
    source = plistlib.loads((IOS/'Info.plist').read_bytes())
    project = (IOS/'Rebound.xcodeproj/project.pbxproj').read_text()
    identifiers = set(re.findall(r'PRODUCT_BUNDLE_IDENTIFIER = ([\w.-]+);', project))
    if len(identifiers) != 1:
        raise ValueError('Ambiguous bundle identifier')
    identifier = bundle_id or identifiers.pop()
    if not re.fullmatch(r'[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+',identifier): raise ValueError('Invalid identifier')
    source.update(CFBundleName='Rebound', CFBundleExecutable='Rebound', CFBundleIdentifier=identifier,
                  CFBundleSupportedPlatforms=['iPhoneOS'], MinimumOSVersion='15.0', UIDeviceFamily=[1],
                  UIRequiredDeviceCapabilities=['arm64'], UILaunchScreen={},
                  CFBundleIcons={'CFBundlePrimaryIcon':{'CFBundleIconFiles':['AppIcon60x60'],'UIPrerenderedIcon':False}})
    version = source['CFBundleShortVersionString']
    build_number = source['CFBundleVersion']
    if not re.fullmatch(r'[0-9]+(?:\.[0-9]+){2}', version) or not build_number.isdecimal():
        raise ValueError('Invalid release version or build number')
    contents = {'Info.plist':plistlib.dumps(source,fmt=plistlib.FMT_BINARY),'Rebound':data,
                'PrivacyInfo.xcprivacy':(IOS/'PrivacyInfo.xcprivacy').read_bytes()}
    icons = IOS/'Assets.xcassets/AppIcon.appiconset'
    for size,scale in [(120,2),(180,3)]:
        contents[f'AppIcon60x60@{scale}x.png']=(icons/f'Icon-{size}.png').read_bytes()
    web = IOS/'Web'
    for p in sorted(web.rglob('*')):
        if p.is_file() and not p.is_symlink():contents['Web/'+p.relative_to(web).as_posix()]=p.read_bytes()
    html=LinkedResources()
    html.feed(contents['Web/index.html'].decode())
    for name in html.files+['confirm.wav','change.wav']:
        if 'Web/'+name not in contents:raise ValueError('Missing web resource '+name)
    output.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=output.parent,delete=False) as f:
        tmp=Path(f.name)
    try:
        with zipfile.ZipFile(tmp,'w') as z:
            for name,blob in sorted(contents.items()):
                entry=zipfile.ZipInfo(PREFIX+name)
                entry.create_system=3
                entry.external_attr=(0o100755 if name=='Rebound' else 0o100644)<<16
                z.writestr(entry,blob,compress_type=zipfile.ZIP_DEFLATED,compresslevel=9)
        with zipfile.ZipFile(tmp) as z:
            if z.testzip() or any(z.read(PREFIX+k)!=v for k,v in contents.items()):
                raise ValueError('IPA round trip failed')
            if z.getinfo(PREFIX+'Rebound').external_attr>>16 != 0o100755: raise ValueError('Missing executable mode')
        os.replace(tmp,output)
    finally:
        tmp.unlink(missing_ok=True)
    print(f'{output}: {len(contents)} bundle resources; {identifier} {version} ({build_number}), arm64, iOS 15.0')
if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('executable',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('--bundle-id',help='Use the identifier of the installed build if it was customized.')
    args=parser.parse_args()
    build(args.executable,args.output,args.bundle_id)
