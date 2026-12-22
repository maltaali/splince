<script lang="ts">
  let { checked, onchange, label, note = '', disabled = false }: {
    checked: boolean; onchange: (checked: boolean) => void; label: string; note?: string; disabled?: boolean
  } = $props()
</script>

<label class="row">
  <span class="grow">{label}{#if note}<small class="muted">{note}</small>{/if}</span>
  <input type="checkbox" role="switch" {checked} {disabled} onchange={(event) => onchange(event.currentTarget.checked)} />
</label>

<style>
  small { display: block; font-size: 13px; line-height: 1.35; margin-top: 2px; padding-right: 12px; }
  input { appearance: none; width: 44px; height: 26px; flex: none; border: 1px solid var(--ink); border-radius: var(--pill); position: relative; cursor: pointer; transition: background var(--t-ui); }
  input::after { content: ''; position: absolute; top: 4px; left: 4px; width: 16px; height: 16px; border-radius: 50%; background: var(--ink); transition: transform var(--t-ui), background var(--t-ui); }
  input:checked { background: var(--ink); }
  input:checked::after { transform: translateX(18px); background: var(--yellow); }
</style>
