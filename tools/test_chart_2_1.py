"""Offline regression through the shipping HTML and native bridge, with captured USD-M BTCUSDT."""
from pathlib import Path
import argparse, json
from playwright.sync_api import sync_playwright

root=Path(__file__).resolve().parent
p=argparse.ArgumentParser()
p.add_argument('--engine',choices=['chromium','webkit'],required=True)
p.add_argument('--browser',type=Path,required=True)
p.add_argument('--index',type=Path,default=root.parent/'ios/Web/index.html')
p.add_argument('--screenshots',type=Path)
args=p.parse_args()
fixture=json.loads((root/'fixtures/chart_btc_2_1.json').read_text())
bridge="""
const F=window.captured;
window.testClock=F.partial[0][0]+60000; Date.now=()=>window.testClock;
window.position=0; window.posts=[];
function postMessage(msg){
  posts.push(msg);
  if(msg.action==='ready') setTimeout(()=>reboundEvent('restore',{feedProtocol:protocol,items:[]}),0);
  if(msg.symbol!=='BTCUSDT'||msg.period!=='5m')return;
  const rows=F.closed.slice(position,160+position).concat([F.partial[position]]);
  if(msg.action==='chartSnapshot') setTimeout(()=>reboundEvent('chartSnapshot',{...msg,rows}),0);
  if(msg.action==='chart') setTimeout(()=>reboundEvent('chartHistory',{...msg,rows}),0);
}
window.webkit={messageHandlers:{rebound:{postMessage}}};
window.nextBar=()=>{
  position=1;testClock=F.partial[1][0]+60000;
  for(const [r,final] of [[F.closed[160],true],[F.partial[1],false]]){
    const [t,o,h,l,c,v,T]=r;
    reboundEvent('tick',{data:{e:'kline',E:Date.now(),s:'BTCUSDT',
      k:{s:'BTCUSDT',i:'5m',t,o,h,l,c,v,T,V:r[9],x:final}}});
  }
};
"""

def state(page):
    return page.locator('#chart').evaluate("e=>[+e.dataset.start,+e.dataset.span,+e.dataset.lastFact,e.dataset.forecastState,+e.dataset.forecastCount]")

def touch(cdp,event,points):
    cdp.send('Input.dispatchTouchEvent',{'type':event,'touchPoints':[dict(id=i+1,x=round(x),y=round(y)) for i,(x,y) in enumerate(points)]})

def run(page,cdp,theme,width,protocol):
    errors=[]; remotes=[]
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.on('request',lambda r: remotes.append(r.url) if r.url.startswith(('http:','https:')) else None)
    page.add_init_script('window.captured='+json.dumps(fixture)+';window.protocol='+str(protocol)+';'+bridge)
    page.goto(args.index.resolve().as_uri())
    page.wait_for_selector('#chart[data-forecast-state="ready"]',timeout=6500)
    page.evaluate("t=>reboundEvent('appearance',{theme:t})",theme)
    assert state(page)[4]==3 and page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    pair=page.evaluate("chartLayout.items.filter(v=>v.bar.t===captured.partial[0][0]).map(v=>[v.predicted,v.x])")
    assert len(pair)==2 and pair[0][0] is False and pair[1][0] is True
    box=page.locator('#chart').bounding_box()
    for row,word in zip(pair,['Текущая цена','Прогноз закрытия']):
        page.mouse.move(box['x']+row[1],box['y']+70)
        assert word in page.locator('#candleInfo').text_content(),(row,word,page.locator('#candleInfo').text_content())
    page.locator('#forecastTab').click()
    assert page.locator('#forecastTable tbody tr').count()==3 and 'Расчёт' in page.locator('#forecastNote').inner_text()
    page.locator('#forecastPrices summary').click()
    assert page.locator('#forecastTable table').is_visible()
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
    page.locator('#forecastPrices summary').click();page.locator('#actionTab').click()
    page.evaluate('scrollTo(0,0)')
    if args.screenshots:
        args.screenshots.mkdir(parents=True,exist_ok=True)
        page.screenshot(path=args.screenshots/f'{args.engine}-{width}-{theme}-{protocol}.png')
    before=state(page);anchor=None;scroll=None
    if cdp:
        box=page.locator('#chart').bounding_box()
        right=float(page.locator('#chart').get_attribute('data-plot-right'))
        mid=round(box['x']+.45*right); y=round(box['y']+80); frac=(mid-box['x'])/right
        touch(cdp,'touchStart',[(mid-20,y),(mid+20,y)])
        for d in [24,28,32,36,40]:touch(cdp,'touchMove',[(mid-d,y),(mid+d,y)])
        touch(cdp,'touchEnd',[])
        after=state(page)
        anchor=abs(before[0]+frac*before[1]*300000-after[0]-frac*after[1]*300000)
        assert after[1]<before[1] and anchor<30000 and page.evaluate('visualViewport.scale')==1,(before,after,anchor)
        touch(cdp,'touchStart',[(mid-40,y),(mid+40,y)])
        for d in [36,32,28]:touch(cdp,'touchMove',[(mid-d,y),(mid+d,y)])
        touch(cdp,'touchEnd',[])
        assert state(page)[1]>after[1]
    else:
        page.locator('#zoomIn').focus();page.keyboard.press('Space')
        assert state(page)[1]<before[1]
    steady=state(page);page.evaluate('nextBar()')
    page.wait_for_function("document.getElementById('chart').dataset.lastFact===String(captured.closed[160][0])")
    assert state(page)[:2]==steady[:2] and state(page)[4]==3
    for bid,goal in [('zoomIn',8),('zoomOut',160)]:
        btn=page.locator('#'+bid)
        for _ in range(22):
            if btn.is_disabled():break
            btn.click()
        assert state(page)[1]==goal
    page.locator('#zoomLive').click()
    assert state(page)[:2]==[before[0]+300000,before[1]]
    if cdp:
        page.evaluate('scrollTo(0,0)'); box=page.locator('#chart').bounding_box()
        x=box['x']+100;y=box['y']+110
        touch(cdp,'touchStart',[(x,y)])
        for delta in [10,25,40,55,75]:
            touch(cdp,'touchMove',[(x,y-delta)]);page.wait_for_timeout(24)
        touch(cdp,'touchEnd',[]);page.wait_for_timeout(150);scroll=page.evaluate('scrollY')
        assert scroll>0
    fact=state(page)[2]
    page.evaluate("dispatchEvent(new Event('offline'))")
    page.wait_for_selector('#chart[data-forecast-state="stale"]')
    assert state(page)[2:]==[fact,'stale',0] and 'устарели' in page.locator('#status').inner_text()
    page.evaluate("dispatchEvent(new Event('online'))");page.wait_for_selector('#chart[data-forecast-state="ready"]')
    page.locator('#symbol').select_option('GRAMUSDT')
    assert not page.locator('#chart').get_attribute('data-last-fact') and state(page)[4]==0
    assert not errors and not remotes,(errors,remotes)
    return dict(theme=theme,width=width,protocol=protocol,anchor_error_ms=anchor,scroll_px=scroll,held_window=steady[:2])

with sync_playwright() as pw:
    browser=getattr(pw,args.engine).launch(executable_path=str(args.browser.resolve()),headless=True,
        args=['--disable-gpu','--no-sandbox','--disable-dev-shm-usage'] if args.engine=='chromium' else [])
    for width,height in [(375,667),(320,568)]:
        for theme in ['light','dark']:
            for proto in [20,21]:
                ctx=browser.new_context(viewport={'width':width,'height':height},color_scheme=theme,
                    is_mobile=True,has_touch=True,device_scale_factor=2,reduced_motion='reduce',timezone_id='UTC')
                page=ctx.new_page()
                result=run(page,ctx.new_cdp_session(page) if args.engine=='chromium' else None,theme,width,proto)
                print(json.dumps(dict(result,engine=args.engine,version=browser.version)),flush=True);ctx.close()
    browser.close()
