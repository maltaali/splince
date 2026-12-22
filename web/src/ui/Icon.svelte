<!-- One stroke weight, square ends, 24-unit grid. -->
<script lang="ts" module>
  const icons = {
    back: 'M15 5l-7 7 7 7', close: 'M6 6l12 12M18 6L6 18', plus: 'M12 5v14M5 12h14',
    search: 'M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l5 5', check: 'M5 12.5l4.5 4.5L19 7.5',
    send: 'M12 20V5M5.5 11.5L12 5l6.5 6.5', mic: 'M12 4a3 3 0 00-3 3v4a3 3 0 006 0V7a3 3 0 00-3-3zM6 11a6 6 0 0012 0M12 17v4',
    micoff: 'M9 9v2a3 3 0 005 2.2M15 11V7a3 3 0 00-5.8-1M6 11a6 6 0 009.5 4.9M18 11a6 6 0 01-.4 2M12 17v4M4 4l16 16',
    call: 'M5 4h4l1.5 5L8 10.5a12 12 0 005.5 5.5l1.5-2.5 5 1.5v4a1 1 0 01-1 1A15 15 0 014 5a1 1 0 011-1z',
    voice: 'M4 10v4M8 6v12M12 9v6M16 4v16M20 10v4', attach: 'M20 11l-8.5 8.5a5 5 0 01-7-7L13 4a3.3 3.3 0 014.7 4.7L9.3 17a1.7 1.7 0 01-2.4-2.4L14.5 7',
    smile: 'M12 3a9 9 0 100 18 9 9 0 000-18zM8.5 14a4 4 0 007 0M9 9.5v.5M15 9.5v.5', reply: 'M9 7l-5 5 5 5M4 12h10a6 6 0 016 6v1', forward: 'M15 7l5 5-5 5M20 12H10a6 6 0 00-6 6v1',
    once: 'M12 4a8 8 0 108 8M15.5 4.8l.5.2M18.6 7.4l.4.5M10.5 9.5L12.5 8.5v7',
    more: 'M5 12h.01M12 12h.01M19 12h.01', copy: 'M9 9h11v11H9zM5 15H4V4h11v1', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
    edit: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3', people: 'M9 5a3.5 3.5 0 100 7 3.5 3.5 0 000-7zM3 20a6 6 0 0112 0M16 5.5a3.5 3.5 0 010 6M17 14.5A6 6 0 0121 20',
    lock: 'M5 11h14v9H5zM8 11V8a4 4 0 018 0v3', bell: 'M6 16V11a6 6 0 0112 0v5l1.5 2h-15zM10 21h4', eye: 'M2.5 12C6 7 9 6 12 6s6 1 9.5 6C18 17 15 18 12 18s-6-1-9.5-6zM12 9.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z',
    device: 'M4 5h16v11H4zM8 20h8', timer: 'M12 7a7 7 0 100 14 7 7 0 000-14zM12 10v4M9 3h6', pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
    mute: 'M6 16v-5a6 6 0 01.8-3M9.5 5.5A6 6 0 0118 11v3M14 18H4.5L6 16M10 21h4M4 4l16 16', file: 'M6 3h8l4 4v14H6zM14 3v4h4',
    download: 'M12 4v12M6.5 10.5L12 16l5.5-5.5M5 20h14', play: 'M8 5l11 7-11 7z', pause: 'M8 5v14M16 5v14', down: 'M5 9l7 7 7-7',
    code: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM18 14h2M14 18v2', archive: 'M4 5h16v4H4zM6 9v11h12V9M10 13h4',
    theme: 'M12 4a8 8 0 100 16 8 8 0 000-16zM12 4v16M12 8h6M12 12h8M12 16h6', key: 'M8 8a4 4 0 100 8 4 4 0 000-8zM12 12h9M18 12v4', right: 'M9 5l7 7-7 7',
    share: 'M12 15V4M7.5 8L12 3.5 16.5 8M5 12v8h14v-8', info: 'M12 3a9 9 0 100 18 9 9 0 000-18zM12 11v5M12 8v.01',
  }
  export type IconName = keyof typeof icons
</script>

<script lang="ts">
  let { name, size = 22 }: { name: IconName; size?: number } = $props()
</script>

<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
  stroke-width={name === 'more' ? 3 : 1.7} stroke-linecap={name === 'more' ? 'round' : 'square'} aria-hidden="true">
  <path d={icons[name]} />
</svg>
