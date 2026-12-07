"""Feed realistic price/volume observations through the WebKit production checkActions path."""
import asyncio
import os
from pathlib import Path
from playwright.async_api import async_playwright


async def main():
    async with async_playwright() as pw:
        browser = await pw.webkit.launch(headless=True, executable_path=os.environ.get('WEBKIT_EXECUTABLE'))
        page = await browser.new_page(viewport={'width': 375, 'height': 667})
        await page.add_init_script('window.webkit={messageHandlers:{rebound:{postMessage(){}}}}')
        await page.goto((Path(__file__).resolve().parents[1] / 'ios/Web/index.html').as_uri())
        result = await page.evaluate("""() => {
          const stamp = Math.floor(Date.now()/300000)*300000 + 90000;
          Date.now = () => stamp;
          const symbol='BTCUSDT', model=models[symbol], t=stamp-90000;
          function run(sign, level, volume, gap, journal=false) {
            const px=diff=>100+sign*diff;
            const prices=Array.from({length:14},(_,i)=>i===13?0:.83-i*.01);
            const c=px(journal?.55:.32);
            const h=Math.max(px(.9),px(-.05)),l=Math.min(px(.9),px(-.05));
            const bar={t,o:px(.35),h,l,c,v:110,buy:sign>0 ? 85 : 25};
            const priorBuy=bar.buy-(sign>0 ? volume : 10-volume);
            Object.assign(model,{bar,stamp,received:stamp,contextTime:t,bounce:null,bounceHistory:[],
              bounceBar:0,bounceSide:'',latch:'',checked:0,decision:null,cooldowns:[],
              context:{atr:1,support:sign===1&&level?100:96,resistance:sign===-1&&level?100:104,
                previous:px(.6),longZones:[],shortZones:[]},
              history:[],lastCheck:{t,c:px(0),stamp:stamp-gap,v:100,buy:priorBuy},
              samples:prices.map((diff,i)=>({stamp:stamp-(14-i)*10000,c:px(diff),v:10,buy:5}))});
            log=[];shown='';checkActions();
            return {pattern:model.bounce?.pattern,side:model.bounce?.side,
              label:el('watch').hidden?'':el('watch').textContent,
              journal:log.length,explanation:el('reason').textContent};
          }
          return [run(1,true,7,10000),run(-1,true,7,10000),run(1,false,7,10000),
            run(1,true,4,10000),run(1,true,7,20000),run(1,true,7,10000,true)];
        }""")
        assert result[0]['pattern'] == 'level' and result[0]['side'] == 'LONG'
        assert 'Отскок вверх от уровня' in result[0]['label'] and result[0]['journal'] == 0
        assert result[1]['pattern'] == 'level' and result[1]['side'] == 'SHORT'
        assert 'Отскок вниз от уровня' in result[1]['label']
        assert all(not case['label'] and not case['journal'] for case in result[2:5]), result
        assert result[5]['journal'] == 1 and '70%' in result[5]['explanation'], result[5]
        await browser.close()
        print('WebKit confirmed both reclaimed levels and independent journal evidence; rejected absent levels, opposing flow and interrupted tape.')


if __name__ == '__main__':
    asyncio.run(main())
