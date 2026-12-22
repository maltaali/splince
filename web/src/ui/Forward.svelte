<!-- Choosing the chats a message is passed on to. -->
<script lang="ts">
  import type { Message } from '../core/model.ts'
  import { app, t } from '../lib/app.svelte.ts'
  import Avatar from './Avatar.svelte'
  import Icon from './Icon.svelte'
  import Sheet from './Sheet.svelte'
  let { message, onclose }: { message: Message; onclose: () => void } = $props()

  /** Enough to pass something on, too few to flood everyone. */
  const LIMIT = 5
  let query = $state('')
  let chosen = $state.raw<string[]>([])
  const chats = $derived(app.chats.filter((chat) =>
    chat.state === 'active' && !(chat.peer && app.vault.contact(chat.peer).blocked)
    && app.chatName(chat).toLocaleLowerCase(app.language).includes(query.trim().toLocaleLowerCase(app.language))))
  const toggle = (id: string) => (chosen = chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id])
  function send() {
    // Closing takes the message away from this dialog, so it is handed over first.
    void app.forward(message, chosen)
    onclose()
  }
</script>

<Sheet title={t('forwardTo')} {onclose}>
  {#if app.chats.length > 6}<input class="field" bind:value={query} placeholder={t('search')} aria-label={t('search')} autocomplete="off" />{/if}
  {#each chats as chat (chat.id)}
    <button class="row" role="checkbox" aria-checked={chosen.includes(chat.id)} disabled={!chosen.includes(chat.id) && chosen.length >= LIMIT} onclick={() => toggle(chat.id)}>
      {#if chat.kind === 'self'}<span class="self"><Icon name="edit" size={18} /></span>{:else}<Avatar id={chat.peer ?? chat.id} name={app.chatName(chat)} image={app.chatAvatar(chat)} size={38} />{/if}
      <span class="grow ellipsis">{app.chatName(chat)}</span>
      <span class={['box', { on: chosen.includes(chat.id) }]}>{#if chosen.includes(chat.id)}<Icon name="check" size={16} />{/if}</span>
    </button>
  {:else}<p class="muted">{t('noResults')}</p>{/each}
  <div class="end"><button class="btn primary wide" disabled={!chosen.length} onclick={send}>{t('forward')}</button></div>
</Sheet>

<style>
  p { padding: 14px 0; }
  .self { width: 38px; height: 38px; flex: none; border-radius: 50%; display: grid; place-items: center; background: var(--ink); color: var(--paper); }
  .end { position: sticky; bottom: 0; padding-top: 18px; background: var(--paper); }
</style>
