import puppeteer, { Browser, Page } from '@cloudflare/puppeteer';

export interface ScreenshotOptions {
  url: string;
  width?: number;
  height?: number;
  quality?: number;
}

export async function generateScreenshot(
  browser: Browser,
  options: ScreenshotOptions
): Promise<Buffer> {
  const { url, width = 1280, height = 720, quality = 80 } = options;

  let page: Page | null = null;

  try {
    page = await browser.newPage();
    
    await page.setViewport({ 
      width, 
      height,
      deviceScaleFactor: 1.5,
    });
    
    await page.goto(url, {
      waitUntil: 'networkidle2',
      timeout: 15000,
    });

    const screenshot = await page.screenshot({
      type: 'webp',
      quality,
    });

    return Buffer.from(screenshot);
  } catch (error) {
    console.error(`Screenshot failed for ${url}:`, error);
    throw error;
  } finally {
    if (page) {
      await page.close();
    }
  }
}
