<!-- Choosing contacts, for new groups and for adding people. -->
<script lang="ts">
  import { parseId } from '../core/identity.ts'
  import { app, t } from '../lib/app.svelte.ts'
  import Avatar from './Avatar.svelte'
  import Icon from './Icon.svelte'
  let { chosen = $bindable(), without = [] }: { chosen: string[]; without?: string[] } = $props()
  let extra = $state.raw<string[]>([])
  let input = $state('')
  const people = $derived([...new Set([...extra, ...app.people])].filter((person) => !without.includes(person)))
  const toggle = (person: string) => (chosen = chosen.includes(person) ? chosen.filter((other) => other !== person) : [...chosen, person])
  function add() {
    const id = parseId(input)
    if (!id || id === app.me) return
    extra = [...extra, id]
    if (!chosen.includes(id)) toggle(id)
    input = ''
  }
</script>

<input class="field" bind:value={input} oninput={add} placeholder={t('enterId')} aria-label={t('enterId')} autocomplete="off" spellcheck="false" />
{#each people as person (person)}
  <button type="button" class="row" role="checkbox" aria-checked={chosen.includes(person)} onclick={() => toggle(person)}>
    <Avatar id={person} name={app.name(person)} image={app.avatar(person)} size={38} /><span class="grow ellipsis">{app.name(person)}</span>
    <span class={['box', { on: chosen.includes(person) }]}>{#if chosen.includes(person)}<Icon name="check" size={16} />{/if}</span>
  </button>
{:else}<p class="muted">{t('noContacts')}</p>{/each}

<style>
  p { padding: 14px 0; }
  .box { width: 24px; height: 24px; border: 1px solid var(--ink); border-radius: 50%; display: grid; place-items: center; transition: background var(--t-fast); } .on { background: var(--ink); color: var(--yellow); }
</style>
