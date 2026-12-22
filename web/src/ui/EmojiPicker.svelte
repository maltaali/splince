<script lang="ts">
  let { onpick }: { onpick: (emoji: string) => void } = $props()
  // A short, hand-picked set. The system keyboard has the rest.
  const sets = [
    '😀 😄 😁 😅 😂 🤣 😊 🙂 😉 😍 🥰 😘 😋 😜 🤪 🤗 🤭 🤔 🫡 🤨 😐 😏 🙄 😬 😌 😴 🤤 😎 🤓 🥳 😕 😟 😮 😳 🥺 😢 😭 😤 😡 🤯 😱 😰 🤒 🤢 🫠 💀 👻 🤖',
    '👍 👎 👌 ✌️ 🤞 🤘 🤙 👈 👉 👆 👇 ✋ 👋 👏 🙌 🤝 🙏 💪 ✍️ 🫶 👀 🧠 💃 🕺',
    '❤️ 🧡 💛 💚 💙 💜 🖤 🤍 💔 💯 ✨ 🔥 ⭐ 🌙 ☀️ ⚡ 🌈 ❄️ 💧 🌊 🌸 🌹 🌱 🌍',
    '🐶 🐱 🐻 🦊 🐼 🐧 🦉 🐢 🐙 🦋 🍎 🍋 🍓 🍕 🍔 🥐 🍰 🍫 ☕ 🍵 🍺 🍷 🎂 🍿',
    '🎉 🎁 🎈 🏆 ⚽ 🏀 🎮 🎲 🎧 🎸 🎬 📷 💻 📱 💡 🔑 🔒 📌 📎 📅 ⏰ 💰 🚀 ✈️ 🚗 🚲 🏠 🏖️ ⛰️ ✅ ❌ ❓ ❗ 💤 👑 💎',
  ].map((set) => set.split(' '))
</script>

<div class="picker scroll">{#each sets as set}<div>{#each set as emoji}<button type="button" onclick={() => onpick(emoji)}>{emoji}</button>{/each}</div>{/each}</div>

<style>
  .picker { max-height: 260px; }
  div > div { display: grid; grid-template-columns: repeat(auto-fill, minmax(42px, 1fr)); border-bottom: 1px solid var(--line); padding: 6px 0; }
  button { height: 42px; font-size: 24px; display: grid; place-items: center; transition: transform 120ms; } @media (hover: hover) { button:hover { transform: scale(1.25); } }
</style>
