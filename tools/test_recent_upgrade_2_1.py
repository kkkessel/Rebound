"""Check the 2.0 -> 2.1 journal through both real index.html files and the native bridge contract."""
import argparse
import json
import os
from pathlib import Path
from playwright.sync_api import expect, sync_playwright


def boot(browser, path, state):
    ctx = browser.new_context(viewport={"width":375,"height":667}, screen={"width":375,"height":667},
                              device_scale_factor=2, is_mobile=True, has_touch=True, locale="ru-RU")
    ctx.route("http**://**", lambda route: route.abort())
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    js = """window.db=SEED;window.writes=0;window.fail=false;
    window.webkit={messageHandlers:{rebound:{postMessage(m) {
      if(m.action==='ready')queueMicrotask(()=>{
        reboundEvent('restore',{markets:db.chartMarkets,selected:db.chartSymbol,items:structuredClone(db.signalHistory),quotes:db.forecastQuotes});
        reboundEvent('appearance',{theme:db.appearance});reboundEvent('sounds',{enabled:!db.muteSounds});
      });
      if(m.action==='saveSignals'){
        if(fail)throw Error('save bridge unavailable');
        if(m.items.length>10)throw Error('storage limit');
        db.signalHistory=structuredClone(m.items);writes++;
      }
      if(m.action==='markets')db.chartMarkets=m.symbols;
      if(m.action==='selectedMarket')db.chartSymbol=m.symbol;
      if(m.action==='theme')db.appearance=m.theme;
      if(m.action==='sounds')db.muteSounds=!m.enabled;
    }}}};"""
    page.add_init_script(js.replace("SEED", json.dumps(state)))
    page.goto(path.as_uri())
    expect(page.locator("html")).to_have_attribute("data-theme","dark")
    return ctx, page, errors


def touch(cdp, kind, x=None, y=None):
    points = [] if x is None else [{"x":x,"y":y,"id":1,"radiusX":3,"radiusY":3}]
    cdp.send("Input.dispatchTouchEvent", {"type":kind,"touchPoints":points})


def detail(page, record):
    return page.locator('#journal details[data-id="'+record["id"]+'"]')


def wrapped(page, record):
    return detail(page,record).locator("..")


def trial(browser, path, saved, engine):
    items = saved["signalHistory"]
    ctx, page, errors = boot(browser,path,saved)
    expect(page.locator("#journal details")).to_have_count(4)
    assert page.evaluate("log") == items and page.evaluate("writes") == 0
    assert page.locator("#openTelegram").get_attribute("href") == "https://t.me/walt"
    other = detail(page,items[0])
    other.locator("summary").click()
    expect(other).to_have_attribute("open","")
    assert "Тейк-профит" in other.inner_text()
    item = wrapped(page,items[1])
    item.scroll_into_view_if_needed()
    box = item.locator("summary").bounding_box()
    x,y = box["x"]+170,box["y"]+23
    target = item.locator("summary")
    action = item.locator(".recentDelete")
    if engine == "chromium":
        cdp = ctx.new_cdp_session(page)
        touch(cdp,"touchStart",x,y)
        touch(cdp,"touchMove",x-30,y+1)
        touch(cdp,"touchMove",x-90,y+1)
        expect(action).to_be_hidden()
        touch(cdp,"touchEnd")
    else:
        # Playwright has no low-level touchscreen drag for WebKit. Feed the
        # application's pointer handlers, then tap Delete through Playwright.
        def pointer(kind, client_x):
            target.dispatch_event(kind, {"isPrimary":True, "pointerId":1, "pointerType":"touch",
                                         "clientX":client_x, "clientY":y, "bubbles":True})
        pointer("pointerdown",x)
        pointer("pointermove",x-90)
        expect(action).to_be_hidden()
        pointer("pointerup",x-90)
    expect(action).to_be_visible()
    assert page.evaluate("writes") == 0
    expect(detail(page,items[1])).not_to_have_attribute("open","")
    action.tap()
    expect(item).to_have_count(0)
    expect(other).to_have_attribute("open","")
    assert page.evaluate("writes") == 1 and page.evaluate("log") == items
    assert page.evaluate("db.signalHistory") == [{**s,"recentHiddenV21":True} if i==1 else s for i,s in enumerate(items)]
    page.evaluate("items=>{reboundEvent('restore',{items}); save({...items[1]}); render();}",items)
    expect(item).to_have_count(0)
    assert page.evaluate("writes") == 1
    page.evaluate("()=>{log[0].result='Цель достигнута';persistJournal();journal()}")
    assert page.evaluate("db.signalHistory[1].recentHiddenV21===true && !Object.hasOwn(log[1],'recentHiddenV21')")
    for theme in ("light","dark"):
        page.evaluate("t=>reboundEvent('appearance',{theme:t})",theme)
        assert page.evaluate("document.documentElement.scrollWidth===375")
        box=page.locator(".recentMore").first.bounding_box()
        assert min(box["width"],box["height"])>=44
    next_state=page.evaluate("db")
    assert {k:v for k,v in next_state.items() if k!="signalHistory"} == {k:v for k,v in saved.items() if k!="signalHistory"}
    assert not errors, errors
    ctx.close()
    ctx,page,errors=boot(browser,path,next_state)
    expect(page.locator("#journal details")).to_have_count(3)
    expect(detail(page,items[1])).to_have_count(0)
    assert page.evaluate("localStorage.length") == 0
    second=wrapped(page,items[2])
    more=second.locator(".recentMore")
    more.press("Enter")
    delete=second.locator(".recentDelete")
    expect(delete).to_be_focused()
    delete.press("Escape")
    expect(more).to_be_focused()
    more.press("Enter")
    page.evaluate("fail=true")
    delete.press("Enter")
    expect(second.get_by_role("status")).to_contain_text("Не удалось")
    assert page.evaluate("writes")==0
    page.evaluate("fail=false")
    delete.press("Enter")
    expect(second).to_have_count(0)
    assert page.evaluate("writes===1 && log.length===4 && log[0].result==='Цель достигнута'")
    assert not errors, errors
    ctx.close()


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--baseline-index",type=Path,required=True)
    p.add_argument("--app-index",type=Path,default=Path(__file__).resolve().parents[1]/"ios/Web/index.html")
    p.add_argument("--chromium",default=os.environ.get("CHROMIUM"))
    p.add_argument("--repeat",type=int,default=1)
    p.add_argument("--engine",choices=("chromium","webkit"),default="chromium")
    a=p.parse_args()
    seed={"signalHistory":[],"chartMarkets":["BTCUSDT","GRAMUSDT"],"chartSymbol":"GRAMUSDT","appearance":"dark",
          "muteSounds":True,"forecastQuotes":{"BTCUSDT":{"c":101.25,"asOf":1700000000000}}}
    with sync_playwright() as pw:
        browser = (pw.webkit.launch(executable_path=os.environ.get("WEBKIT_EXECUTABLE")) if a.engine=="webkit"
                   else pw.chromium.launch(executable_path=a.chromium))
        ctx,page,errors=boot(browser,a.baseline_index.resolve(strict=True),seed)
        page.evaluate("""()=>{const n=Date.now()-900000;for(let i=0;i<4;i++){
          const symbol=i%2?'BTCUSDT':'GRAMUSDT', observedAt=n+i*10000;
          save({id:'r13-'+symbol+'-'+observedAt,symbol,observedAt,side:i%2?'LONG':'SHORT',entry:100+i,stop:95,target:105,
            barTime:observedAt-observedAt%interval,expiresAt:observedAt+300000});
        }}""")
        expect(page.locator("#journal details")).to_have_count(4)
        saved=page.evaluate("db")
        assert page.evaluate("writes")==4 and not errors
        ctx.close()
        for i in range(a.repeat):
            trial(browser,a.app_index.resolve(strict=True),saved,a.engine)
            print("PASS",i+1,"/",a.repeat,"2.0 -> 2.1 -> cold start; touch/keyboard, state and settings",flush=True)
        print(a.engine,browser.version,"375x667; mocked NSUserDefaults bridge, both stock index.html files")
        browser.close()


if __name__ == "__main__":
    main()
