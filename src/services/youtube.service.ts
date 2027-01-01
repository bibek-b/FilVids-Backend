
import { env } from "../config/env";
import {
  ITopic,
  SearchResponse,
  VideoResult,
  VideosResponse,
} from "../types/types";

import { parseDuration, formatDuration } from "../utils/duration";
import getThumbnail from "../utils/youtube-service/getThumbnail";
import getTopicKeywords from "../utils/youtube-service/getTopicKeywords";
import isClearlyShort from "../utils/youtube-service/isClearlyShort";
import isVideoRelevant from "../utils/youtube-service/isVideoRelevant";

import { MAX_RETURNED_VIDEOS } from "../config/constants";

// Reusable YouTube API request function.
async function youtubeGet<T>(
  endpoint: string,
  params: Record<string, string>,
): Promise<T> {
  const url = new URL(
    `https://www.googleapis.com/youtube/v3/${endpoint}`,
  );

  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  url.searchParams.set("key", env.youtubeApiKey);

  let response: Response;

  try {
    response = await fetch(url);
  } catch {
    throw new Error("Unable to connect to YouTube API");
  }

  if (!response.ok) {
    throw new Error(
      `YouTube API request failed with status ${response.status}`,
    );
  }

  return response.json() as Promise<T>;
}

// Validate whether the search query belongs to the selected topic.
export function isTopicQueryAllowed(
  topic: ITopic,
  query: string,
): boolean {
  if (/\bmovies?\b/i.test(query)) {
    return false;
  }

  const keywords = getTopicKeywords(topic);

  const normalizedQuery = query.toLowerCase();

  return keywords.some((keyword) => {
    const normalizedKeyword = keyword.toLowerCase();

    return (
      normalizedQuery.includes(normalizedKeyword) ||
      normalizedQuery.includes(`${normalizedKeyword}s`)
    );
  });
}

// Search YouTube and return up to three eligible videos.
export async function findBestVideos(
  topic: ITopic,
  query: string,
): Promise<VideoResult[]> {

  // Songs can be shorter than four minutes.
  // Other topics use YouTube's medium-duration filter.
  const videoDuration =
    topic.id === "songs" ? "any" : "medium";

  // First API call: fetch five candidates.
  const searchResult = await youtubeGet<SearchResponse>(
    "search",
    {
      part: "snippet",
      type: "video",
      q: `${topic.name} ${query}`,
      order: "relevance",
      maxResults: "5",
      videoEmbeddable: "true",
      videoDuration,
      safeSearch: "strict",
    },
  );

  const candidateIds = [
    ...new Set(
      (searchResult.items || [])
        .map((item) => item.id?.videoId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];

  if (candidateIds.length === 0) {
    return [];
  }

  // Second API call: retrieve candidate metadata.
  const videosResult = await youtubeGet<VideosResponse>(
    "videos",
    {
      part: "snippet,contentDetails,status",
      id: candidateIds.join(","),
    },
  );

  const videosById = new Map(
    (videosResult.items || []).map((video) => [
      video.id,
      video,
    ]),
  );

  const keywords = getTopicKeywords(topic);
  const eligibleVideos: VideoResult[] = [];

  // Preserve YouTube's original relevance order.
  for (const videoId of candidateIds) {
    const video = videosById.get(videoId);

    if (!video) continue;

    const title = video.snippet?.title;
    const channelTitle = video.snippet?.channelTitle;
    const isoDuration = video.contentDetails?.duration;

    // Reject non-embeddable videos.
    if (video.status?.embeddable !== true) continue;

    // Reject live streams and upcoming premieres.
    if (
      video.snippet?.liveBroadcastContent === "live" ||
      video.snippet?.liveBroadcastContent === "upcoming"
    ) {
      continue;
    }

    if (!isoDuration || !title || !channelTitle) continue;

    const seconds = parseDuration(isoDuration);

    if (seconds === null) continue;

    // Reject videos up to three minutes to avoid Shorts.
    if (seconds <= 180) continue;

    if (isClearlyShort(video)) continue;

    // Reject unrelated videos.
    if (!isVideoRelevant(video, keywords)) continue;

    eligibleVideos.push({
      videoId: video.id,
      title,
      channelTitle,
      thumbnailUrl: getThumbnail(video),
      duration: formatDuration(seconds),
    });

    // Stop once we have three eligible videos.
    if (eligibleVideos.length >= MAX_RETURNED_VIDEOS) {
      break;
    }
  }

  return eligibleVideos;
}
