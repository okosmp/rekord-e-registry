export function photoSrc(url: string | null | undefined): string {
  if (!url) return '';
  if (url.startsWith('/')) return url;
  if (/^https?:\/\//i.test(url)) {
    return `https://wsrv.nl/?url=${encodeURIComponent(url)}`;
  }
  return url;
}