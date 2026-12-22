import './styles/app.css'
import { mount } from 'svelte'
import { app } from './lib/app.svelte.ts'
import Root from './ui/Root.svelte'

mount(Root, { target: document.getElementById('app')! })
void app.boot()

// Keyboards on iOS cover the page instead of resizing it.
const viewport = window.visualViewport
viewport?.addEventListener('resize', () => {
  const root = document.documentElement
  root.style.setProperty('--viewport', `${viewport.height}px`)
  // iOS lays its keyboard over the page and still reports the room for the home bar below it.
  root.classList.toggle('keyboard', viewport.scale < 1.05 && innerHeight - viewport.height > 150)
  window.scrollTo(0, 0)
})
