import './styles/app.css'
import { mount } from 'svelte'
import { app } from './lib/app.svelte.ts'
import Root from './ui/Root.svelte'

mount(Root, { target: document.getElementById('app')! })
void app.boot()

// Keyboards on iOS cover the page instead of resizing it.
const viewport = window.visualViewport
viewport?.addEventListener('resize', () => {
  document.documentElement.style.setProperty('--viewport', `${viewport.height}px`)
  window.scrollTo(0, 0)
})
