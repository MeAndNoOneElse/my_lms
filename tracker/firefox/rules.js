/* global globalThis */
;(() => {
  const defaultGroups = {
    'Видео': ['youtube.com', 'youtube-nocookie.com', 'youtu.be', 'vkvideo.ru', 'tiktok.com'],
    'Соцсети': ['vk.com', 'vkontakte.ru', 'instagram.com', 'facebook.com', 'ok.ru', 'reddit.com', 'twitch.tv', 'x.com', 'twitter.com'],
  }
  function hostOf(value) {
    try {
      const url = new URL(value)
      if (!['http:', 'https:'].includes(url.protocol)) return null
      return url.hostname.toLowerCase().replace(/\.$/, '')
    } catch { return null }
  }
  function blockedHost(host, groups) {
    return !!host && Object.values(groups).flat().some(domain => host === domain || host.endsWith('.' + domain))
  }
  function videoKey(value, allowVkShare = false) {
    try {
      const url = new URL(value), host = hostOf(value)
      if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
      if (['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'].includes(host)) {
        const id = host === 'youtu.be' ? url.pathname.slice(1)
          : /^\/watch\/?$/.test(url.pathname) ? url.searchParams.get('v')
          : url.pathname.match(/^\/(?:shorts|live)\/([^/]+)\/?$/)?.[1]
        return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? `yt:${id}` : null
      }
      if (['vk.com', 'www.vk.com', 'm.vk.com', 'vkvideo.ru', 'www.vkvideo.ru'].includes(host)) {
        const id = url.pathname.match(/^\/video(-?\d{1,20}_\d{1,20})\/?$/)?.[1]
          || (allowVkShare && ['vk.com', 'www.vk.com', 'm.vk.com'].includes(host)
            ? url.searchParams.get('z')?.match(/(?:^|\/)video(-?\d{1,20}_\d{1,20})(?:$|[/?])/)?.[1] : null)
        return id ? `vk:${id}` : null
      }
      if (['tiktok.com', 'www.tiktok.com', 'm.tiktok.com'].includes(host)) {
        const match = url.pathname.match(/^\/@[A-Za-z0-9._]{1,40}\/video\/(\d{8,28})\/?$/)
        return match ? `tt:${match[1]}` : null
      }
    } catch { /* invalid URL */ }
    return null
  }
  function mayNavigate(url, grant, groups, now = Date.now()) {
    if (!blockedHost(hostOf(url), groups)) return true
    return !!grant && grant.until > now && videoKey(url) === grant.video
  }
  globalThis.TrackerRules = { defaultGroups, hostOf, blockedHost, videoKey, mayNavigate }
})()
