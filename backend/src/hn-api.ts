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

export async function getTop5Stories(): Promise<HNStory[]> {
  const ids = await getTopStoryIds();
  const top20Ids = ids.slice(0, 20);

  const stories: HNStory[] = [];
  
  for (const id of top20Ids) {
    const story = await getStory(id);
    if (story && story.url) {
      stories.push(story);
    }
    if (stories.length >= 5) break;
  }

  return stories;
}
