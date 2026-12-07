"""Open the original Web entry taken from a built IPA. This test uses a simulated native bridge."""
import argparse
import os
import plistlib
import tempfile
import zipfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from test_feed_2_1 import INIT

ROOT = Path(__file__).resolve().parents[1]
PREFIX = 'Payload/Rebound.app/'


def extract_web(ipa, target, *, version="3.0.0", build="12", minimum="15.0"):
    with zipfile.ZipFile(ipa) as archive:
        assert archive.testzip() is None
        info = plistlib.loads(archive.read(PREFIX + 'Info.plist'))
        assert (info['CFBundleShortVersionString'], info['CFBundleVersion']) == (version, build)
        assert info['MinimumOSVersion'] == minimum
        exe = archive.getinfo(PREFIX + info['CFBundleExecutable'])
        assert (exe.external_attr >> 16) & 0o111
        source = ROOT / 'ios' / 'Web'
        expected = {p.relative_to(source).as_posix(): p for p in source.rglob('*') if p.is_file()}
        members = {m[len(PREFIX+'Web/'):] for m in archive.namelist() if m.startswith(PREFIX+'Web/')}
        assert members == expected.keys(), (members - expected.keys(), expected.keys() - members)
        for name, path in expected.items():
            blob = archive.read(PREFIX + 'Web/' + name)
            assert blob == path.read_bytes(), name
            dest = target / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(blob)
        return info['CFBundleIdentifier'], len(expected)


def inspect(browser, entry):
    ctx = browser.new_context(viewport={'width':375,'height':667}, device_scale_factor=2, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.add_init_script(INIT)
    page.goto(entry.as_uri())
    assert page.evaluate("calls('ready').length") == 1
    page.evaluate("restore(21)")
    page.wait_for_function("calls('chartSnapshot','BTCUSDT','5m').length===1")
    page.evaluate("fill(calls('chartSnapshot','BTCUSDT','5m')[0],rows(300000,edge(300000)))")
    expect(page.locator('#direction')).to_have_text('Ждать')
    page.locator('#forecastTab').tap()
    expect(page.locator('#forecastTitle')).to_have_text('Прогноз OHLC')
    page.locator('#forecastPrices summary').tap()
    expect(page.locator('#forecastTable tbody tr')).to_have_count(3)
    assert page.locator('#forecastTable tbody td .rb-value').count() == 12
    assert 'Расчёт' in page.locator('#forecastNote').inner_text()
    assert page.locator('#openTelegram').get_attribute('href') == 'https://t.me/walt'
    for tab in ('settings','wallet','home'):
        page.locator(f'[data-screen="{tab}"]').tap()
        expect(page.locator('#' + tab)).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), tab
    page.evaluate("reboundEvent('appearance',{theme:'dark'})")
    expect(page.locator('html')).to_have_attribute('data-theme','dark')
    page.evaluate("reboundEvent('appearance',{theme:'light'})")
    expect(page.locator('html')).to_have_attribute('data-theme','light')
    assert not errors, errors
    ctx.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ipa', type=Path)
    parser.add_argument('--browser', choices=['chromium', 'webkit'], default='webkit')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        web = Path(folder) / 'Payload/Rebound.app/Web'
        identifier, count = extract_web(args.ipa, web)
        with sync_playwright() as pw:
            browser = getattr(pw, args.browser).launch(executable_path=os.getenv(args.browser.upper()+'_EXECUTABLE'))
            inspect(browser, web / 'index.html')
            print(f'{identifier} 3.0.0 (12); {count} packaged Web files identical. {args.browser} {browser.version}: '
                  'ready, restored settings, WAIT, twelve OHLC fields, main tabs, 375x667, light/dark passed.')
            browser.close()


if __name__ == '__main__':
    main()
