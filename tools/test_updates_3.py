"""Run the update flow from the actual index extracted from the IPA."""
import argparse
import os
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from test_packaged_2_1 import extract_web

DOWNLOAD = "https://github.com/kkkessel/Rebound/releases/download/"


def release(version, *, asset=True, body="Улучшен график."):
    name = f"Rebound-{version}.ipa"
    return {
        "tag_name": "v" + version, "draft": False, "prerelease": False, "body": body,
        "assets": [{
            "name": name, "state": "uploaded", "size": 123,
            "browser_download_url": f"{DOWNLOAD}v{version}/{name}"
        }] if asset else [],
    }


def run(browser, entry, width):
    page = browser.new_page(viewport={"width": width, "height": 667}, has_touch=True, is_mobile=True)
    messages, errors, requests = [], [], []
    page.expose_function("captureNative", lambda message: messages.append(message))
    page.add_init_script("window.webkit={messageHandlers:{rebound:{postMessage:m=>window.captureNative(m)}}};")
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("request", lambda r: requests.append(r.url) if r.url.startswith(("http:", "https:")) else None)
    page.goto(entry.as_uri())
    page.evaluate("reboundEvent('restore',{feedProtocol:21,version:'3.0.0'})")
    page.locator('[data-screen="settings"]').tap()
    expect(page.locator("#installedVersion")).to_have_text("3.0.0")
    check = page.locator("#checkUpdate")
    download = page.locator("#downloadUpdate")
    status = page.locator("#updateStatus")
    for theme in ("light", "dark"):
        page.evaluate("theme=>reboundEvent('appearance',{theme})", theme)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        assert check.bounding_box()["height"] >= 44

    def query(status_code, response, expected):
        before = len([m for m in messages if m["action"] == "checkUpdate"])
        check.tap()
        expect(check).to_be_disabled()
        expect(status).to_have_text("Проверяем GitHub…")
        page.evaluate("document.getElementById('checkUpdate').click()")
        page.evaluate("reply=>reboundEvent('updateResult',reply)", {"status": status_code, "release": response})
        expect(check).to_be_enabled()
        expect(status).to_have_text(expected)
        assert len([m for m in messages if m["action"] == "checkUpdate"]) == before + 1

    query(200, release("3.0.0"), "У вас актуальная версия.")
    expect(download).to_be_hidden()
    query(200, release("2.12.0"), "У вас актуальная версия.")
    query(404, {}, "Опубликованных выпусков пока нет.")
    query(429, {}, "GitHub временно ограничил запросы. Попробуйте позже.")
    query(0, {}, "Не удалось проверить обновления. Попробуйте ещё раз.")
    beta = {**release("4.0.0"), "prerelease": True}
    query(200, beta, "Не удалось прочитать данные о выпуске.")
    query(200, release("3.1.0", asset=False), "Доступна версия 3.1.0. IPA для неё ещё не загружен.")
    expect(download).to_be_hidden()
    bad = release("3.1.1")
    bad["assets"][0]["browser_download_url"] = "https://example.invalid/Rebound-3.1.1.ipa"
    query(200, bad, "Доступна версия 3.1.1. IPA для неё ещё не загружен.")
    expect(download).to_be_hidden()
    notes = '<img src=x onerror=alert(1)>\nГрафик обновлён.'
    query(200, release("3.10.0", body=notes), "Доступна версия 3.10.0.")
    assert page.locator("#updateNotes").text_content() == notes
    assert page.locator("#updateNotes img").count() == 0
    download.tap()
    assert [m for m in messages if m["action"] == "downloadUpdate"] == [
        {"action": "downloadUpdate", "version": "3.10.0"}
    ]
    page.evaluate("reboundEvent('updateDownloadFailed',{})")
    expect(status).to_have_text("Не удалось открыть загрузку IPA. Попробуйте ещё раз.")
    assert not errors, errors
    assert not requests, requests
    page.context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ipa", type=Path)
    parser.add_argument("--browser", choices=("webkit", "chromium"), default="webkit")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder, sync_playwright() as pw:
        web = Path(folder) / "Web"
        identifier, count = extract_web(args.ipa, web, version="3.0.0", build="12", minimum="15.0")
        engine = getattr(pw, args.browser)
        browser = engine.launch(executable_path=os.getenv(args.browser.upper() + "_EXECUTABLE"))
        for width in (320, 375):
            run(browser, web / "index.html", width)
        print(f"{args.browser} {browser.version} at 320 and 375: {identifier}, {count} packaged Web files, update flow passed.")
        browser.close()
