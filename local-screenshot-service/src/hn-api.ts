export interface HNStory {
    id: number;
    title: string;
    url?: string;
    score: number;
    by: string;
    time: number;
    descendants: number;
}

const HN_API_BASE = 'https://hacker-news.firebaseio.com/v0';

export async function getTopStoryIds(): Promise<number[]> {
    const response = await fetch(`${HN_API_BASE}/topstories.json`);
    if (!response.ok) {
        throw new Error(`Failed to fetch top stories: ${response.statusText}`);
    }
    return response.json();
}

export async function getStory(id: number): Promise<HNStory | null> {
    const response = await fetch(`${HN_API_BASE}/item/${id}.json`);
    if (!response.ok) {
        return null;
    }
    const story = await response.json();

    if (!story || story.type !== 'story' || story.deleted || story.dead) {
        return null;
    }

    return story;
}

export async function getTop100Stories(): Promise<HNStory[]> {
    const ids = await getTopStoryIds();
    const top150Ids = ids.slice(0, 150);

    const stories: HNStory[] = [];

    for (const id of top150Ids) {
        const story = await getStory(id);
        if (story && story.url) {
            stories.push(story);
        }
        if (stories.length >= 100) break;
    }

    return stories;
}

// Frontend-compatible story format
export interface FrontendStory {
    id: number;
    title: string;
    url: string;
    domain: string;
    points: number;
    user: string;
    time: number;
    time_ago: string;
    comments_count: number;
}

function timeAgo(time: number): string {
    const between = Date.now() / 1000 - Number(time);
    if (between < 3600) {
        const mins = Math.floor(between / 60);
        return `${mins} minute${mins === 1 ? '' : 's'} ago`;
    } else if (between < 86400) {
        const hours = Math.floor(between / 3600);
        return `${hours} hour${hours === 1 ? '' : 's'} ago`;
    } else {
        const days = Math.floor(between / 86400);
        return `${days} day${days === 1 ? '' : 's'} ago`;
    }
}

function getDomain(url: string): string {
    try {
        return new URL(url).hostname.replace('www.', '');
    } catch {
        return 'unknown';
    }
}

export function transformForFrontend(stories: HNStory[]): FrontendStory[] {
    return stories.map(story => ({
        id: story.id,
        title: story.title,
        url: story.url || `https://news.ycombinator.com/item?id=${story.id}`,
        domain: story.url ? getDomain(story.url) : 'news.ycombinator.com',
        points: story.score,
        user: story.by,
        time: story.time,
        time_ago: timeAgo(story.time),
        comments_count: story.descendants || 0,
    }));
}

