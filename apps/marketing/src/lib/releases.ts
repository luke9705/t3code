const REPO = "pingdotgg/t3code";

export const RELEASES_URL = `https://github.com/${REPO}/releases`;
export const NIGHTLY_RELEASES_URL = `${RELEASES_URL}?q=nightly&expanded=true`;

const LATEST_API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
// GitHub's latest endpoint excludes prereleases; the newest nightly comes from the ordered release list.
const LIST_API_URL = `https://api.github.com/repos/${REPO}/releases?per_page=10`;

export type ReleaseChannel = "stable" | "nightly";

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
}

export interface Release {
  tag_name: string;
  html_url: string;
  published_at: string;
  assets: ReleaseAsset[];
}

function cacheKey(channel: ReleaseChannel) {
  return `t3code-${channel}-release`;
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GitHub API responded ${response.status}`);
  return response.json();
}

async function fetchStable(): Promise<Release> {
  return fetchJson(LATEST_API_URL);
}

async function fetchNightly(): Promise<Release> {
  for (let page = 1; ; page++) {
    const list = await fetchJson<Release[]>(`${LIST_API_URL}&page=${page}`);
    const nightly = list.find((release) => release.tag_name?.includes("-nightly."));
    if (nightly) return nightly;
    if (list.length < 10) throw new Error("No nightly release found");
  }
}

export async function fetchLatestRelease(channel: ReleaseChannel = "stable"): Promise<Release> {
  const key = cacheKey(channel);
  try {
    const cached = sessionStorage.getItem(key);
    const release = cached && JSON.parse(cached);
    if (Array.isArray(release?.assets) && typeof release.tag_name === "string") return release;
  } catch {
    // Storage may be disabled or contain a partial response.
  }

  const data = channel === "nightly" ? await fetchNightly() : await fetchStable();

  if (data?.assets) {
    try {
      sessionStorage.setItem(key, JSON.stringify(data));
    } catch {
      // A storage quota or privacy setting must not hide a successful download lookup.
    }
  }

  return data;
}
