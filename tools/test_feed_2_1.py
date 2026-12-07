"""Verify the shipped HTML entry with native bridge events. Fixtures are deterministic UI test data."""
import argparse
import os
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
INIT = """
window.mail=[];
window.webkit={messageHandlers:{rebound:{postMessage(message){mail.push(message);}}}};
window.wall=Math.floor(Date.now()/3600000)*3600000+120000+2000;
Date.now=()=>wall;
window.calls=(action,symbol,period)=>mail.filter(r=>r.action===action&&(!symbol||r.symbol===symbol)&&(!period||r.period===period));
window.restore=ver=>reboundEvent('restore',{feedProtocol:ver,markets:['BTCUSDT','GRAMUSDT'],selected:'BTCUSDT',
 items:[{id:'from20',symbol:'SOLUSDT',side:'LONG',entry:50,stop:49,target:52,observedAt:wall-3600000}]});
window.rows=(ms,last,count=160,price=100)=>Array.from({length:count},(_,i)=>{
 const t=last-(count-i-1)*ms;
 return [t,price,price+5,price-5,price,50,t+ms-1,0,2,25,0,0];});
window.fill=(req,arr)=>reboundEvent('chartSnapshot',{requestId:req.requestId,symbol:req.symbol,period:req.period,rows:arr});
window.packet=(symbol,tf,t,ms,c=100,v=60)=>({data:{s:symbol,e:'kline',E:wall,k:{s:symbol,i:tf,t,
 T:t+ms-1,o:100,h:Math.max(105,c),l:95,c,v,V:0.7*v,x:false}}});
window.edge=ms=>Math.floor(wall/ms)*ms;
window.bounces=state=>{
 const core=Array(state==='WAIT'?22:21).fill([100,100.5,99.5,100]);
 if(state!=='WAIT')core.push([99.6,99.8,99.08,99.19]);
 if(state==='CONFIRMED'||state==='CANCELLED')core.push([99.19,100.15,99.1,99.94]);
 if(state==='CANCELLED')core.push([99.94,100.05,99.75,99.85],[99.85,99.95,98.8,98.85]);
 return core.map(([o,h,l,c],i)=>{const t=edge(60000)-(core.length-i)*60000;
 return [t,o,h,l,c,1,t+59999,0,1,0.5,0,0];});};
"""


def run(browser, version):
    page = browser.new_page(viewport={"width":375,"height":667},has_touch=True)
    errors = []
    net = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on("request", lambda r: net.append(r.url) if r.url.startswith(("http:", "https:")) else None)
    page.add_init_script(INIT)
    page.goto((ROOT/"ios/Web/index.html").as_uri())
    def wait(expr):
        # Poll from the driver: WebKit can reject wait_for_function's in-page
        # reevaluation under the production script-src policy.
        deadline = time.monotonic() + 5.5
        while not page.evaluate("()=>(" + expr + ")"):
            if time.monotonic() >= deadline:
                raise AssertionError("Timed out waiting for " + expr)
            page.wait_for_timeout(100)
    def call(js):
        return page.evaluate("()=>{"+js+"}")
    call(f"restore({version})")
    action = "chartSubscribe" if version == 21 else "chart"
    wait(f"calls('{action}','BTCUSDT','5m').length===1")
    assert page.locator("#direction").inner_text()=="Ждать"
    assert "SOL" in page.locator("#journal").inner_text()
    assert page.locator("#openTelegram").get_attribute("href")=="https://t.me/walt"
    if version == 21:
        wait("calls('chartSnapshot','BTCUSDT','1m').length==1")
        call("""const q=calls('chartSnapshot','BTCUSDT','5m').at(-1);
           fill({...q,symbol:'GRAMUSDT'},rows(300000,edge(300000)));""")
        assert page.locator("#price").inner_text()=="—"
        call("""fill(calls('chartSnapshot','BTCUSDT','5m').at(-1),rows(300000,edge(300000)));
                fill(calls('chartSnapshot','BTCUSDT','1m').at(-1),bounces('EARLY'));""")
        wait("models.BTCUSDT.minuteBounce?.result.state==='EARLY'")
        wait("document.getElementById('watch').textContent.includes('Раннее предупреждение')")
    else:
        wait("calls('newsPrices','BTCUSDT').length===1")
        call("""const q=calls('chart','BTCUSDT','5m').at(-1), m=calls('newsPrices','BTCUSDT').at(-1);
         reboundEvent('chartHistory',{generation:q.generation,rows:rows(300000,edge(300000))});
         reboundEvent('newsPrices',{...m,rows:bounces('CONFIRMED')});""")
        wait("models.BTCUSDT.minuteBounce?.result.state==='CONFIRMED'")
    wait("chartFeedState.dataStatus==='fresh' && candles.length===159")
    assert page.locator("#direction").inner_text()=="Ждать"
    assert call("return !mail.some(r=>r.action==='saveSignals'&&r.items.some(s=>s.id!=='from20'));")
    # Confirmed trading decisions still come from the independent five-minute scanner.
    call("""reboundEvent('tick',packet('BTCUSDT','5m',edge(300000),300000,102,80));
       const req=calls('history','BTCUSDT').at(-1);
       reboundEvent('history',{symbol:'BTCUSDT',until:req.until,rows:rows(300000,req.until-300000,64)});
       checkActions(); checkActions();""")
    wait("log.filter(s=>s.id!=='from20').length===1")
    assert page.locator("#direction").inner_text()=="LONG"
    assert call("return log[0].side==='LONG' && log[0].symbol==='BTCUSDT';")
    # A real click changes selected market. The old symbol must never cover this viewport.
    page.locator("#symbol").select_option("GRAMUSDT")
    wait(f"calls('{action}','GRAMUSDT','5m').length===1")
    assert page.locator("#direction").inner_text()=="Ждать"
    assert page.locator("#price").inner_text()=="—"
    if version == 21:
        call("""fill(calls('chartSnapshot','BTCUSDT','5m').at(-1),rows(300000,edge(300000),160,999));
          fill(calls('chartSnapshot','GRAMUSDT','5m').at(-1),rows(300000,edge(300000),160,70));""")
    else:
        call("""reboundEvent('chartHistory',{generation:calls('chart','BTCUSDT','5m').at(-1).generation,rows:rows(300000,edge(300000),160,999)});
          reboundEvent('chartHistory',{generation:calls('chart','GRAMUSDT','5m').at(-1).generation,rows:rows(300000,edge(300000),160,70)});""")
    wait("liveBar?.c===70 && chartFeedState.symbol==='GRAMUSDT'")
    call("reboundEvent('pause',{});reboundEvent('pause',{});")
    wait("chartFeedState.connection==='paused' && chartFeedState.stale && liveBar.c===70")
    assert page.locator("#direction").inner_text()=="Ждать"
    call("reboundEvent('resume',{});reboundEvent('resume',{});")
    wait(f"calls('{action}','GRAMUSDT','5m').length===2")
    page.locator("#periods button[value='1h']").click()
    wait(f"calls('{action}','GRAMUSDT','1h').length===1")
    if version == 21:
        call("""const q=calls('chartSnapshot','GRAMUSDT','1h').at(-1);
          fill(q,rows(3600000,edge(3600000),160,104));
          const prev=calls('chartSubscribe','GRAMUSDT','5m').at(-1);
          reboundEvent('chartTick',{generation:prev.generation,packet:packet('GRAMUSDT','1h',edge(3600000),3600000,240)});""")
    else:
        call("""const q=calls('chart','GRAMUSDT','1h').at(-1);
         reboundEvent('chartHistory',{generation:q.generation,rows:rows(3600000,edge(3600000),160,104)});""")
    wait("chartFeedState.interval==='1h' && liveBar?.c===104")
    if version == 21:
        # Drop the active chart socket. A duplicate end or queued tick from it must not
        # replace the last good candle or create additional physical subscriptions.
        call("""window.oldSub=calls('chartSubscribe','GRAMUSDT','1h').at(-1).generation;
          reboundEvent('chartEnd',{generation:oldSub});reboundEvent('chartEnd',{generation:oldSub});
          reboundEvent('chartTick',{generation:oldSub,packet:packet('GRAMUSDT','1h',edge(3600000),3600000,450)});
        """)
        wait("chartFeedState.stale && liveBar.c===104 && el('direction').textContent==='Ждать'")
        wait("calls('chartSubscribe','GRAMUSDT','1h').length===2")
        call("""fill(calls('chartSnapshot','GRAMUSDT','1h').at(-1),rows(3600000,edge(3600000),160,104));
          const q=calls('chartSubscribe','GRAMUSDT','1h').at(-1);
          reboundEvent('chartTick',{generation:q.generation,packet:packet('GRAMUSDT','1h',edge(3600000),3600000,111,90)});""")
        wait("chartFeedState.dataStatus==='fresh' && liveBar.c===111")
        before=call("return calls('chartSnapshot','GRAMUSDT','1h').length")
        call("""wall+=3600000;
          const q=calls('chartSubscribe','GRAMUSDT','1h').at(-1);
          reboundEvent('chartTick',{generation:q.generation,packet:packet('GRAMUSDT','1h',edge(3600000),3600000,115,100)});""")
        wait("chartFeedState.dataStatus==='gap' && liveBar.c===115")
        wait(f"calls('chartSnapshot','GRAMUSDT','1h').length==={before+1}")
        call("""fill(calls('chartSnapshot','GRAMUSDT','1h').at(-1),rows(3600000,edge(3600000),160,104));""")
        wait("chartFeedState.dataStatus==='fresh' && candles.length===159 && liveBar.c===115")
        assert call("return new Set(candles.map(b=>b.t)).size===159 && log.length===2")
        assert page.locator("#direction").inner_text()=="Ждать"
    assert call("return !calls('chartSubscribe').length || !calls('chart').length;")
    assert not errors,errors
    assert not net,net
    page.close()


def states(browser):
    for expected, text in [("WAIT","пока не подтверждён"),("EARLY","Раннее предупреждение"),
                           ("CONFIRMED","Подтверждённый отскок"),("CANCELLED","отскок отменён")]:
        page=browser.new_page(viewport={"width":375,"height":667})
        page.add_init_script(INIT)
        page.goto((ROOT/"ios/Web/index.html").as_uri())
        page.evaluate("restore(21)")
        page.wait_for_function("calls('chartSnapshot','BTCUSDT','1m').length===1")
        page.evaluate("s=>fill(calls('chartSnapshot','BTCUSDT','1m')[0],bounces(s))",expected)
        page.wait_for_function("s=>models.BTCUSDT.minuteBounce?.result.state===s",arg=expected)
        page.wait_for_function("s=>document.getElementById('watch').textContent.includes(s)",arg=text)
        assert page.locator("#direction").inner_text()=="Ждать"
        assert page.evaluate("!mail.some(x=>x.action==='saveSignals' && x.items.some(s=>s.id!=='from20'))")
        page.close()


if __name__ == "__main__":
    ap=argparse.ArgumentParser()
    ap.add_argument("--browser",choices=["webkit","chromium"],default="webkit")
    ap.add_argument("--executable")
    a=ap.parse_args()
    with sync_playwright() as p:
        engine=getattr(p,a.browser)
        browser=engine.launch(headless=True,executable_path=a.executable or os.getenv(a.browser.upper()+"_EXECUTABLE"))
        print("Engine",a.browser,browser.version,flush=True)
        for ver in [20,21]:
            run(browser,ver)
            print("PASS native protocol",ver,"initialization, scanner, WAIT, switch, pause/resume, stale generation, chart TF")
        states(browser)
        print("PASS minute WAIT/EARLY/CONFIRMED/CANCELLED in shipped UI, all independent of trade journal")
        browser.close()
