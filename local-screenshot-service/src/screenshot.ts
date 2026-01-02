import puppeteer, { Browser, Page } from 'puppeteer';

export interface ScreenshotOptions {
    url: string;
    width?: number;
    height?: number;
    quality?: number;
}

let browserInstance: Browser | null = null;

export async function getBrowser(): Promise<Browser> {
    if (!browserInstance) {
        browserInstance = await puppeteer.launch({
            headless: true,
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-gpu',
            ],
        });
    }
    return browserInstance;
}

export async function closeBrowser(): Promise<void> {
    if (browserInstance) {
        await browserInstance.close();
        browserInstance = null;
    }
}

export async function generateScreenshot(
    options: ScreenshotOptions
): Promise<Buffer> {
    const { url, width = 1280, height = 720, quality = 80 } = options;

    const browser = await getBrowser();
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
            timeout: 30000,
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
