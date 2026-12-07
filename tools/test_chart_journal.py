"""Regression tests for the ten-signal journal, candle inspector and forecast panel."""
import asyncio
import os
from pathlib import Path
from playwright.async_api import async_playwright

async def main():
    async with async_playwright() as pw:
        browser=await pw.webkit.launch(headless=True,executable_path=os.environ.get('WEBKIT_EXECUTABLE'))
        page=await browser.new_page(viewport={'width':375,'height':647},timezone_id='Europe/Moscow')
        errors=[]
        page.on('pageerror',lambda e:errors.append(str(e)))
        await page.add_init_script('window.events=[];window.webkit={messageHandlers:{rebound:{postMessage(o){events.push(o)}}}}')
        await page.goto((Path(__file__).resolve().parents[1]/'ios/Web/index.html').as_uri())
        contracts = page.locator('#symbol option')
        assert await contracts.evaluate_all("rows=>rows.map(o=>o.value)") == ['BTCUSDT', 'GRAMUSDT']
        assert await page.evaluate("Object.keys(marketArchive).length > 100 && marketArchive.GRAMUSDT.decimals===3")
        # A 1.7 journal entry for a now-hidden contract must survive initial migration.
        await page.evaluate("""() => reboundEvent('restore',{items:[{id:'legacy',symbol:'SOLUSDT',side:'LONG',
              entry:50,stop:49,target:52,observedAt:Date.now()-960000}]})""")
        assert 'SOL' in await page.locator('.journalLead').inner_text()
        assert 'Неактуален' in await page.locator('.journalLead .signalState').inner_text()
        await page.locator('#symbol').select_option('GRAMUSDT')
        assert await page.evaluate("events.filter(e=>e.action==='chart').at(-1).symbol==='GRAMUSDT'")
        await page.locator('#forecastTab').click()
        assert 'Архивная цена' in await page.locator('#forecastNote').inner_text()
        await page.locator('#symbol').select_option('BTCUSDT')
        await page.locator('#forecastTab').click()
        assert 'Архивная цена' in await page.locator('#forecastNote').inner_text()
        assert 'USDT' in await page.locator('#forecastBand').inner_text()
        await page.locator('#actionTab').click()
        await page.evaluate("""() => {
          const n=Date.now(),m=models.BTCUSDT;m.bar={t:n-n%interval,c:100};m.stamp=m.received=n;
          const items=Array.from({length:14},(_,i)=>({id:'s'+i,symbol:'BTCUSDT',side:'LONG',entry:100,stop:95,target:105,observedAt:n-i*5000,expiresAt:n+30000}));
          items[0].result='Цель достигнута';
          reboundEvent('restore',{items:items.reverse()});
        }""")
        assert await page.locator('#journal details').count()==10
        assert await page.locator('.journalLead').get_attribute('data-id')=='s1'
        assert await page.locator('.journalRest details').first.get_attribute('data-id')=='s0'
        assert (await page.locator('#journal .rank').all_text_contents())==list(map(str,range(1,11)))
        assert await page.locator('.journalLead .signalState').inner_text()=='Актуален'
        assert await page.evaluate("events.filter(e=>e.action==='saveSignals').at(-1).items.map(s=>s.id).join(',')==='s0,s1,s2,s3,s4,s5,s6,s7,s8,s9'")
        await page.locator('.journalLead summary').click()
        await page.evaluate("()=>{log.forEach(s=>s.expiresAt=Date.now()-1);render();}")
        assert await page.locator('.journalLead').get_attribute('data-id')=='s0'
        assert await page.locator('#journal details[data-id=s1]').get_attribute('open') is not None
        assert set(await page.locator('#journal .signalState').all_text_contents())=={'Неактуален'}
        await page.evaluate("""()=>{
          window.fixture=()=>{
            selected=el('symbol').value;const d=duration(),now=Date.now();
            const t=period==='1w'?Math.floor((now-345600000)/d)*d+345600000:Math.floor(now/d)*d;
            const rows=Array.from({length:64},(_,i)=>{const a=t+(i-63)*d,c=103+Math.sin(i);
              return [a,103,105,101,c,10,a+d-1];});
            chartHistory({generation,rows});chartTick({data:{E:now,k:{s:selected,i:period,t,o:103,h:105,l:101,c:104,v:12,T:t+d-1,x:false}}});render();
          };fixture();
        }""")
        await page.locator('#forecastTab').click()
        assert await page.locator('#forecastPanel').is_visible()
        assert 'USDT' in await page.locator('#forecastBand').inner_text()
        assert await page.evaluate('chartLayout.bars.length===17')
        for period in ['1m','5m','15m','1h','4h','1d','1w']:
            await page.locator(f'#periods button[value="{period}"]').click()
            await page.evaluate('fixture()')
            values=await page.evaluate("""()=>{
              const canvas=el('chart'),rect=canvas.getBoundingClientRect();
              const inspect=(i,type)=>canvas.dispatchEvent(new PointerEvent(type,{bubbles:true,clientX:rect.left+(i+.5)*chartLayout.step,pointerType:type==='pointerdown'?'touch':'mouse'}));
              inspect(2,'pointermove');const past=chartLayout.bars[2],pastText=el('candleInfo').textContent;
              inspect(chartLayout.bars.length-1,'pointerdown');
              return [pastText,price(past.c),clocks.format(past.t+duration()-1),el('candleInfo').textContent,el('forecastHorizon').textContent];
            }""")
            assert 'Закрытие' in values[0] and values[1] in values[0] and values[2] in values[0]
            assert 'закроется' in values[3] and '3 свечи' in values[4]
        await page.evaluate("()=>{chartStamp=Date.now()-30000;forecastQuotes.BTCUSDT.asOf=chartStamp;render()}")
        assert 'Последние закрытые свечи' in await page.locator('#forecastNote').inner_text()
        assert 'USDT' in await page.locator('#forecastBand').inner_text()
        await page.locator('[data-screen=settings]').click()
        await page.locator('#marketPicker summary').click()
        await page.locator('#marketSearch').fill('zzreboundzz')
        assert await page.locator('#marketResults button').count()==0
        await page.locator('#marketSearch').fill('eth/usdt')
        await page.locator('.addMarket[data-symbol=ETHUSDT]').click()
        saved=await page.evaluate("events.filter(e=>e.action==='markets').at(-1).symbols")
        assert saved == ['BTCUSDT', 'GRAMUSDT', 'ETHUSDT']
        await page.locator('[data-screen=home]').click()
        await page.locator('#symbol').select_option('ETHUSDT')
        assert await page.locator('#candleInfo').is_hidden()
        assert 'Архивная цена' in await page.locator('#forecastNote').inner_text()
        await page.evaluate("""() => {
          reboundEvent('restore',{quotes:{ETHUSDT:{c:1234,asOf:Date.now()-60000}}});
          render();
        }""")
        assert 'Сохранённая котировка' in await page.locator('#forecastNote').inner_text()
        assert '1234' in (await page.locator('#forecastValue').inner_text()).replace('\u00a0','')
        await page.locator('#actionTab').click()
        assert await page.locator('#actionPanel').is_visible()
        await page.evaluate('fixture()')
        assert await page.evaluate('chartLayout.bars.length===36')
        await page.evaluate("""() => {
          const now=Date.now(),m=models.ETHUSDT;
          m.context={atr:1, longZones:[], shortZones:[], support:100, resistance:102};
          m.samples=Array.from({length:14},(_,i)=>({c:i===13?100:101.22-i*.01,stamp:now-(14-i)*10000,v:10,buy:4}));
          const bar={t:now-now%interval,c:100.55,v:110,buy:57};
          m.bar=bar;m.stamp=m.received=now;
          m.lastCheck={t:bar.t,stamp:now-10000,v:100,buy:50};
          observeBounce('ETHUSDT',m,bar);signalView(m,true);
        }""")
        assert 'Отскок вверх' in await page.locator('#watch').inner_text()
        for width in [320,375,430]:
            await page.set_viewport_size(dict(width=width,height=647))
            assert await page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        await page.locator('[data-screen=settings]').click()
        await page.locator('.removeMarket[data-symbol=ETHUSDT]').click()
        assert await page.evaluate("!(models.ETHUSDT) && selected==='BTCUSDT' && events.filter(e=>e.action==='chart').at(-1).symbol===selected")
        # Native sends both fields together on each launch. Restoring a saved selection
        # must attach the matching chart, while an obsolete ticker is removed once.
        await page.reload()
        await page.evaluate("saved=>reboundEvent('restore',{markets:saved,selected:'ETHUSDT'})", saved)
        assert await contracts.evaluate_all('rows=>rows.map(o=>o.value)')==saved
        assert await page.evaluate("selected==='ETHUSDT' && events.filter(e=>e.action==='chart').at(-1).symbol===selected")
        await page.evaluate("()=>reboundEvent('restore',{markets:['OLDUSDT','GRAMUSDT'],selected:'OLDUSDT'})")
        assert await page.evaluate("selected==='GRAMUSDT' && names.length===1 && events.filter(e=>e.action==='markets').at(-1).symbols[0]==='GRAMUSDT'")
        assert await page.locator('.removeMarket').is_disabled()
        assert not errors,errors
        print('Journal, candle inspector, 7 forecast intervals, stale and cold starts, restored quotes, reaction and action zoom passed.')
        await browser.close()
if __name__=='__main__':asyncio.run(main())
