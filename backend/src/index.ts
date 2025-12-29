import puppeteer from '@cloudflare/puppeteer';
import { getTop5Stories } from './hn-api';
import { generateScreenshot } from './screenshot';

export interface Env {
  BROWSER: Fetcher;
  SCREENSHOTS: R2Bucket;
}

async function processScreenshots(env: Env): Promise<void> {
  console.log('Starting screenshot generation job...');

  const stories = await getTop5Stories();
  console.log(`Fetched ${stories.length} stories from HN`);

  const browser = await puppeteer.launch(env.BROWSER);

  let processed = 0;
  let skipped = 0;
  let failed = 0;

  for (const story of stories) {
    if (!story.url) {
      skipped++;
      continue;
    }

    const screenshotKey = `${story.id}.webp`;

    try {
      const exists = await env.SCREENSHOTS.head(screenshotKey);
      if (exists) {
        skipped++;
        console.log(`Screenshot already exists for ${story.id}, skipping`);
        continue;
      }

      console.log(`Generating screenshot for story ${story.id}: ${story.title}`);
      
      const screenshot = await generateScreenshot(browser, {
        url: story.url,
      });

      await env.SCREENSHOTS.put(screenshotKey, screenshot, {
        httpMetadata: {
          contentType: 'image/webp',
          cacheControl: 'public, max-age=2592000',
        },
      });

      processed++;
      console.log(`Successfully saved screenshot for ${story.id}`);
      
    } catch (error) {
      failed++;
      console.error(`Failed to process screenshot for ${story.id}:`, error instanceof Error ? error.message : String(error));
    }
  }

  await browser.close();

  console.log(`Screenshot job completed. Processed: ${processed}, Skipped: ${skipped}, Failed: ${failed}`);
}

export default {
  async scheduled(
    controller: ScheduledController,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    console.log(`Cron triggered at ${new Date().toISOString()}`);
    ctx.waitUntil(processScreenshots(env));
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/trigger' && request.method === 'POST') {
      await processScreenshots(env);
      return new Response('Screenshot generation triggered', { status: 200 });
    }

    if (url.pathname === '/health') {
      return new Response('OK', { status: 200 });
    }

    return new Response('BetterHacker Screenshot Worker\n\nEndpoints:\n- POST /trigger - Manually trigger screenshot generation\n- GET /health - Health check', {
      status: 200,
      headers: { 'Content-Type': 'text/plain' },
    });
  },
} satisfies ExportedHandler<Env>;
