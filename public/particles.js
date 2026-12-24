/* ============================================================================
   Interactive Constellation Particles Background (Vanilla ES6 Canvas)
   - Adapts colors automatically to light/dark theme (`data-theme`)
   - Subtle mouse-link interaction & HiDPI crispness
   - Toggleable via `#particlesToggle` (persisted in localStorage)
   - Pauses automatically when tab is hidden or reduced motion is preferred
   ============================================================================ */

const STORAGE_KEY = 'academic-rag-particles';
const MAX_LINK_DIST = 155;
const MOUSE_LINK_DIST = 190;

const THEMES = {
  light: {
    node: 'rgba(42, 62, 180, 0.80)',
    nodeAlt: 'rgba(104, 62, 224, 0.72)',
    line: [54, 82, 223],
    lineAlpha: 0.42,
    mouseAlpha: 0.68,
    glow: false,
  },
  dark: {
    node: 'rgba(140, 172, 255, 0.92)',
    nodeAlt: 'rgba(154, 114, 255, 0.86)',
    line: [120, 156, 255],
    lineAlpha: 0.48,
    mouseAlpha: 0.76,
    glow: true,
  },
};

function initParticles() {
  const canvas = document.getElementById('particlesCanvas');
  if (!canvas) return;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const toggleBtn = document.getElementById('particlesToggle');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let enabled = localStorage.getItem(STORAGE_KEY) !== 'off' && !reducedMotion;
  let width = 0;
  let height = 0;
  let particles = [];
  let rafId = null;
  let palette = getPalette();

  const mouse = { x: null, y: null };

  function getPalette() {
    const mode = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    return THEMES[mode];
  }

  function updateToggleUI() {
    if (!toggleBtn) return;
    toggleBtn.classList.toggle('is-active', enabled);
    toggleBtn.setAttribute('aria-pressed', String(enabled));
    toggleBtn.title = enabled ? 'Hide background particles' : 'Show background particles';
  }

  function resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const targetCount = Math.max(48, Math.min(105, Math.floor((width * height) / 12000)));
    if (particles.length === 0) {
      particles = Array.from({ length: targetCount }, () => createParticle());
    } else if (particles.length < targetCount) {
      while (particles.length < targetCount) {
        particles.push(createParticle());
      }
    } else if (particles.length > targetCount) {
      particles.length = targetCount;
    }
  }

  function createParticle() {
    const speed = 0.25 + Math.random() * 0.4;
    const angle = Math.random() * Math.PI * 2;
    return {
      x: Math.random() * width,
      y: Math.random() * height,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      r: 2.0 + Math.random() * 2.1,
      alt: Math.random() > 0.65,
    };
  }

  function step() {
    ctx.clearRect(0, 0, width, height);

    if (!enabled) {
      rafId = null;
      return;
    }

    // Move & wrap/bounce particles smoothly
    for (const p of particles) {
      p.x += p.vx;
      p.y += p.vy;

      if (p.x < -10) p.x = width + 10;
      else if (p.x > width + 10) p.x = -10;

      if (p.y < -10) p.y = height + 10;
      else if (p.y > height + 10) p.y = -10;
    }

    const [lr, lg, lb] = palette.line;

    // Connecting lines between nearby nodes
    for (let i = 0; i < particles.length; i++) {
      const a = particles[i];
      for (let j = i + 1; j < particles.length; j++) {
        const b = particles[j];
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const distSq = dx * dx + dy * dy;

        if (distSq < MAX_LINK_DIST * MAX_LINK_DIST) {
          const dist = Math.sqrt(distSq);
          const alpha = (1 - dist / MAX_LINK_DIST) * palette.lineAlpha;
          ctx.strokeStyle = `rgba(${lr}, ${lg}, ${lb}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }
      }

      // Soft interactive line toward cursor
      if (mouse.x !== null && mouse.y !== null) {
        const dx = a.x - mouse.x;
        const dy = a.y - mouse.y;
        const distSq = dx * dx + dy * dy;
        if (distSq < MOUSE_LINK_DIST * MOUSE_LINK_DIST) {
          const dist = Math.sqrt(distSq);
          const alpha = (1 - dist / MOUSE_LINK_DIST) * palette.mouseAlpha;
          ctx.strokeStyle = `rgba(${lr}, ${lg}, ${lb}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(mouse.x, mouse.y);
          ctx.stroke();
        }
      }
    }

    // Draw nodes
    ctx.save();
    if (palette.glow) {
      ctx.shadowColor = 'rgba(120, 175, 255, 0.7)';
      ctx.shadowBlur = 7;
    }
    for (const p of particles) {
      ctx.fillStyle = p.alt ? palette.nodeAlt : palette.node;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    rafId = window.requestAnimationFrame(step);
  }

  function start() {
    if (!enabled || document.hidden || rafId !== null) return;
    rafId = window.requestAnimationFrame(step);
  }

  function stop() {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    ctx.clearRect(0, 0, width, height);
  }

  // Event listeners
  window.addEventListener('resize', () => {
    resize();
    if (!enabled) ctx.clearRect(0, 0, width, height);
  });

  window.addEventListener('mousemove', (e) => {
    mouse.x = e.clientX;
    mouse.y = e.clientY;
  });

  window.addEventListener('mouseout', () => {
    mouse.x = null;
    mouse.y = null;
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
    } else {
      start();
    }
  });

  // React instantly to light/dark theme toggle
  const observer = new MutationObserver(() => {
    palette = getPalette();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme'],
  });

  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      enabled = !enabled;
      localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
      updateToggleUI();
      if (enabled) start();
      else stop();
    });
  }

  // Boot
  resize();
  updateToggleUI();
  if (enabled) start();
}

initParticles();
