import cron from 'node-cron';
import { getTop100Stories, transformForFrontend } from './hn-api.js';
import { generateScreenshot, closeBrowser } from './screenshot.js';
import { uploadToR2, checkExists } from './r2-upload.js';

// In-memory cache of known screenshot IDs (avoids R2 HEAD requests)
const knownScreenshots = new Set<number>();

async function processScreenshots(): Promise<void> {
    console.log(`[${new Date().toISOString()}] Starting screenshot job...`);

    try {
        const stories = await getTop100Stories();
        console.log(`Fetched ${stories.length} stories from HN`);

        // Upload stories.json for frontend
        const frontendStories = transformForFrontend(stories);
        const storiesJson = JSON.stringify(frontendStories);
        await uploadToR2('stories.json', Buffer.from(storiesJson), 'application/json');
        console.log('Uploaded stories.json to R2');

        let processed = 0;
        let skipped = 0;
        let failed = 0;

        for (const story of stories) {
            if (!story.url) {
                skipped++;
                continue;
            }

            const screenshotKey = `${story.id}.webp`;

            // Check local cache first
            if (knownScreenshots.has(story.id)) {
                skipped++;
                continue;
            }

            try {
                // Check R2 only if not in local cache
                const exists = await checkExists(screenshotKey);
                if (exists) {
                    knownScreenshots.add(story.id);
                    skipped++;
                    console.log(`Screenshot already exists for ${story.id}, skipping`);
                    continue;
                }

                console.log(`Generating screenshot for story ${story.id}: ${story.title}`);

                const screenshot = await generateScreenshot({
                    url: story.url,
                });

                await uploadToR2(screenshotKey, screenshot);
                knownScreenshots.add(story.id);

                processed++;
                console.log(`Successfully saved screenshot for ${story.id}`);

            } catch (error) {
                failed++;
                console.error(
                    `Failed to process screenshot for ${story.id}:`,
                    error instanceof Error ? error.message : String(error)
                );
            }
        }

        console.log(`Screenshot job completed. Processed: ${processed}, Skipped: ${skipped}, Failed: ${failed} (cache size: ${knownScreenshots.size})`);
    } catch (error) {
        console.error('Screenshot job failed:', error);
    }
}

// Graceful shutdown
process.on('SIGINT', async () => {
    console.log('Shutting down...');
    await closeBrowser();
    process.exit(0);
});

process.on('SIGTERM', async () => {
    console.log('Shutting down...');
    await closeBrowser();
    process.exit(0);
});

// Run immediately on startup
console.log('BetterHacker Local Screenshot Service started');
console.log('Running initial screenshot job...');
await processScreenshots();

// Schedule to run every 5 minutes
console.log('Scheduling screenshot job to run every 5 minutes...');
cron.schedule('*/5 * * * *', async () => {
    await processScreenshots();
});

// Keep process alive
console.log('Service is running. Press Ctrl+C to stop.');
