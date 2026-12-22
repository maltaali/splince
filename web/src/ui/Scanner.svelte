<script lang="ts">
  import { onMount } from 'svelte'
  import { t } from '../lib/app.svelte.ts'
  let { onscan }: { onscan: (text: string) => void } = $props()
  let video = $state<HTMLVideoElement>()!
  let denied = $state(false)

  onMount(() => {
    let stream: MediaStream | undefined
    let stopped = false
    void (async () => {
      const { default: jsQR } = await import('jsqr')
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } })
      } catch {
        denied = true
        return
      }
      if (stopped) return stream.getTracks().forEach((track) => track.stop())
      video.srcObject = stream
      await video.play()
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      while (!stopped) {
        const side = Math.min(video.videoWidth, video.videoHeight)
        if (side) {
          canvas.width = canvas.height = 480
          context.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, 480, 480)
          const found = jsQR(context.getImageData(0, 0, 480, 480).data, 480, 480)
          if (found?.data) return onscan(found.data)
        }
        await new Promise((resolve) => setTimeout(resolve, 120))
      }
    })()
    return () => {
      stopped = true
      stream?.getTracks().forEach((track) => track.stop())
    }
  })
</script>

{#if denied}<p class="muted">{t('cameraDenied')}</p>
{:else}<div><video bind:this={video} muted playsinline></video><i class="stripe"></i></div>{/if}

<style>
  div { position: relative; aspect-ratio: 1; background: #131412; border-radius: var(--r); overflow: hidden; }
  video { width: 100%; height: 100%; object-fit: cover; }
  i { position: absolute; left: 0; right: 0; top: 0; animation: scan 2.4s cubic-bezier(.45, 0, .55, 1) infinite alternate; }
  @keyframes scan { to { top: calc(100% - 6px); } }
</style>
