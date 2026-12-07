"""Regression checks for the personal Walt entry point, including upgrade from 1.7."""
import asyncio
import os
from pathlib import Path

from playwright.async_api import async_playwright


ROOT = Path(__file__).resolve().parents[1]
WALLET_URL = "https://t.me/walt"
BRIDGE = """
window.bridgeMessages = [];
window.webkit = {messageHandlers: {rebound: {postMessage(message) {
  window.bridgeMessages.push(message);
}}}};
"""


async def main():
    async with async_playwright() as pw:
        browser = await pw.webkit.launch(
            headless=True, executable_path=os.environ.get("WEBKIT_EXECUTABLE")
        )
        page = await browser.new_page(viewport={"width": 375, "height": 647})
        requests, errors = [], []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("request", lambda request: requests.append(request.url))
        await page.add_init_script(BRIDGE)
        await page.goto((ROOT / "ios/Web/index.html").as_uri())
        await page.locator('[data-screen="wallet"]').click()
        wallet = page.locator("#wallet")
        assert await wallet.get_by_role("heading", name="Личный счёт").is_visible()
        assert await wallet.locator("form, input, #balances, #positions").count() == 0
        await page.locator("#waltAccess summary").click()
        assert await page.locator("#waltAccess p").is_visible()
        assert "агентского" in await page.locator("#waltAccess p").inner_text()
        assert "личного" in await page.locator("#waltAccess p").inner_text()

        # Use the same ordinary link intercepted by WKNavigationDelegate in the IPA.
        # Prevent browser navigation after the app's click handler so we can inspect
        # the actual destination without opening or authenticating any Telegram account.
        await page.evaluate("""() => document.addEventListener('click', event => {
          const link = event.target.closest('a');
          if (link) {
            window.testDestination = link.href;
            event.preventDefault();
          }
        })""")
        await page.evaluate("reboundEvent('waltTelegramFailed', {})")
        assert "@walt" in await page.locator("#walletStatus").inner_text()
        await wallet.get_by_role("link", name="Открыть Walt в Telegram").click()
        assert await page.evaluate("window.testDestination") == WALLET_URL
        assert await page.locator("#walletStatus").inner_text() == ""
        await page.evaluate("reboundEvent('pause', {}); reboundEvent('resume', {})")
        # A late reply from a previous application's agent connection must be inert.
        await page.evaluate("""reboundEvent('waltReply', {id: 1, data: {
          session: {access: 'stale-agent-token'}, accounts: [{balance_available: '431.20'}]
        }})""")
        assert "431.20" not in await wallet.inner_text()
        for width, height in [(320, 550), (375, 647), (667, 355)]:
            await page.set_viewport_size(dict(width=width, height=height))
            for tab in ["home", "settings", "wallet"]:
                await page.locator('[data-screen="' + tab + '"]').click()
                assert await page.evaluate("document.documentElement.scrollWidth <= innerWidth"), (tab, width)
        assert not any("wallettg.net" in url for url in requests)
        assert await page.evaluate("bridgeMessages.every(message => message.action !== 'walt')")
        assert not errors, errors
        await browser.close()

    native = (ROOT / "ios/Native/main.m").read_text()
    assert '@"tg://resolve?domain=walt"' in native
    assert '@"https://t.me/walt"' in native
    assert "walletOperation:" not in native and "bot-relay/public-api" not in native
    assert "SecItemDelete" in native and "SecItemCopyMatching" not in native
    print("WebKit: personal Walt entry point, failed launch, retry, no agent traffic, viewport checks OK.")


if __name__ == "__main__":
    asyncio.run(main())
