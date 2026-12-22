/** Draws every icon from the mark. Run after changing it: `node scripts/icons.ts`. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

const web = new URL('../web/public/icons/', import.meta.url).pathname
const android = new URL('../android/app/src/main/res/', import.meta.url).pathname
mkdirSync(web, { recursive: true })

const strand = (w: number) =>
  `M${71 - w} 29A${21 - w} ${21 - w} 0 1 0 50 ${50 - w}A${21 + w} ${21 + w} 0 1 1 ${29 - w} 71`
const BRIGHT = ['#E0503A', '#E5A815', '#7FB0B5']
const mark = (colors: string[]) =>
  colors.map((color, i) => `<path d="${strand(9 - i * 9)}" fill="none" stroke="${color}" stroke-width="9"/>`).join('')
/** `scale` is the size of the mark relative to the picture. */
const icon = (scale: number, corner: number, colors = BRIGHT, background = '#131412') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">` +
  (background ? `<rect width="100" height="100" rx="${corner}" fill="${background}"/>` : '') +
  `<g transform="translate(50 50) scale(${scale}) translate(-50 -50)">${mark(colors)}</g></svg>`

/** A silhouette: the gaps between the strands have to stay visible in one colour. */
const silhouette = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${[11, 0, -11]
  .map((w) => `<path d="${strand(w)}" fill="none" stroke="#fff" stroke-width="7"/>`).join('')}</svg>`

writeFileSync(`${web}icon.svg`, icon(0.72, 20))

const browser = await chromium.launch()
const page = await browser.newPage()
async function png(svg: string, size: number, path: string) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(`<style>*{margin:0}svg{display:block;width:100vw;height:100vh}</style>${svg}`)
  await page.screenshot({ path, omitBackground: true })
}
await png(icon(0.72, 20), 192, `${web}icon-192.png`)
await png(icon(0.72, 20), 512, `${web}icon-512.png`)
await png(icon(0.58, 0), 512, `${web}maskable-512.png`)
await png(icon(0.68, 0), 180, `${web}apple-touch-icon.png`)
await png(silhouette, 96, `${web}badge.png`)
await png(icon(0.52, 0, BRIGHT, ''), 432, `${android}drawable-nodpi/ic_launcher_foreground.png`)
await png(icon(0.8, 0, BRIGHT, ''), 512, `${android}drawable-nodpi/splash.png`)
await png(silhouette, 96, `${android}drawable-nodpi/ic_notification.png`)
await browser.close()
