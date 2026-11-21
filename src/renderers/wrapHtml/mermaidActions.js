// Mermaid diagrams for every app-engine app (task 902).
//
// Any <pre class="mermaid"> on the page, or in a component swapped in later, is drawn with Mermaid, which is loaded
// from the CDN on first use only (pages without diagrams never load it). A template just emits the diagram source:
//   <pre class="mermaid">{{mermaid}}</pre>
// Handlebars-escaped source is fine: Mermaid decodes entities before parsing.
//
// Clicks are data, like row clicks: a diagram node opts in with the Mermaid line "click <nodeId> wfMermaidClick", and
// the click runs the enclosing component's "node_click" actions (page_components.actions), with
//   {{id}}   = the node id with its leading letters removed (n145 -> 145); data-node-prefix="x" on the <pre> sets the
//              exact prefix to strip instead
//   {{node}} = the raw Mermaid node id
// e.g. { "node_click": { "action": "setVals", "values": { "sys_node_id": "{{id}}" }, "refresh": ["sysmap-diagram"] } }
//
// Runs inside wrapHtml's page script, after actionEngine.js, so parseActions, resolvePlaceholders, getActionValue,
// applySwap and refreshComponents are in scope.
export const mermaidActionsCode = `
      const MERMAID_SRC = 'https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js';
      let mermaidLoading = null;
      const loadMermaid = () => {
        if (window.mermaid) return Promise.resolve(window.mermaid);
        if (!mermaidLoading) {
          mermaidLoading = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = MERMAID_SRC;
            script.onload = () => {
              // 'loose' is what lets "click <id> wfMermaidClick" call a page function.
              window.mermaid.initialize({ startOnLoad: false, securityLevel: 'loose', theme: 'neutral',
                flowchart: { htmlLabels: true, useMaxWidth: true } });
              resolve(window.mermaid);
            };
            script.onerror = () => { mermaidLoading = null; reject(new Error('the Mermaid library did not load')); };
            document.head.appendChild(script);
          });
        }
        return mermaidLoading;
      };

      const mermaidStyle = document.createElement('style');
      // Hide the raw source until it is drawn, so the page never flashes diagram text.
      mermaidStyle.textContent = 'pre.mermaid{background:none;border:0;margin:0;white-space:pre;}'
        + 'pre.mermaid:not([data-processed]){visibility:hidden;}'
        + 'pre.mermaid .node{cursor:default;} pre.mermaid .node.clickable{cursor:pointer;}'
        + '.mermaid-error{padding:8px 12px;color:#a33;border:1px solid #e3b4b4;border-radius:4px;}'
        + 'pre.mermaid[data-panzoom]{overflow:hidden;cursor:grab;touch-action:none;}'
        + 'pre.mermaid[data-panzoom].mermaid-dragging{cursor:grabbing;}'
        + 'pre.mermaid[data-panzoom] svg{display:block;max-width:none !important;}'
        + '.mermaid-zoombar{display:flex;gap:4px;align-items:center;margin:0 0 4px;font-size:12px;color:#777;}'
        + '.mermaid-zoombar button{min-width:28px;padding:2px 8px;border:1px solid #ccc;border-radius:4px;background:#fff;cursor:pointer;}'
        + '.mermaid-zoombar button:hover{background:#f2f2f2;}';
      document.head.appendChild(mermaidStyle);

      // Zoom and drag (task 902). Works on the SVG viewBox, so text stays sharp at any zoom.
      // Wheel zooms toward the pointer, drag moves, +/-/Fit buttons sit above the diagram. A press that moved more
      // than a few pixels is a drag, and the click that follows is swallowed so it does not open a node.
      const enablePanZoom = (pre) => {
        const svg = pre.querySelector('svg');
        if (!svg || pre.dataset.panzoom) return;
        pre.dataset.panzoom = 'on';

        let base = svg.viewBox && svg.viewBox.baseVal && svg.viewBox.baseVal.width
          ? { x: svg.viewBox.baseVal.x, y: svg.viewBox.baseVal.y, w: svg.viewBox.baseVal.width, h: svg.viewBox.baseVal.height }
          : null;
        if (!base) { const b = svg.getBBox(); base = { x: b.x, y: b.y, w: b.width, h: b.height }; }
        let view = { ...base };

        // Fill the width; height follows the diagram's shape but stays between 260px and 75% of the window.
        const width = pre.clientWidth || 600;
        const height = Math.round(Math.min(Math.max(base.h * (width / base.w), 260), window.innerHeight * 0.75));
        svg.removeAttribute('style');
        svg.setAttribute('width', '100%');
        svg.setAttribute('height', String(height));
        svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');

        const apply = () => svg.setAttribute('viewBox', view.x + ' ' + view.y + ' ' + view.w + ' ' + view.h);
        const toSvg = (clientX, clientY) => {
          const ctm = svg.getScreenCTM();
          if (!ctm) return { x: view.x + view.w / 2, y: view.y + view.h / 2 };
          const p = svg.createSVGPoint();
          p.x = clientX; p.y = clientY;
          const q = p.matrixTransform(ctm.inverse());
          return { x: q.x, y: q.y };
        };
        const zoomAt = (factor, clientX, clientY) => {
          const newW = view.w * factor;
          if (newW < base.w / 40 || newW > base.w * 4) return;   // stop at 40x in, 4x out
          const p = toSvg(clientX, clientY);
          view = { x: p.x - (p.x - view.x) * factor, y: p.y - (p.y - view.y) * factor, w: newW, h: view.h * factor };
          apply();
        };
        const zoomCenter = (factor) => {
          const r = svg.getBoundingClientRect();
          zoomAt(factor, r.left + r.width / 2, r.top + r.height / 2);
        };

        svg.addEventListener('wheel', (event) => {
          event.preventDefault();
          zoomAt(event.deltaY > 0 ? 1.15 : 1 / 1.15, event.clientX, event.clientY);
        }, { passive: false });

        let drag = null;
        let dragged = false;
        const onMove = (event) => {
          if (!drag) return;
          const dx = event.clientX - drag.clientX;
          const dy = event.clientY - drag.clientY;
          if (!dragged && Math.abs(dx) + Math.abs(dy) > 4) { dragged = true; pre.classList.add('mermaid-dragging'); }
          if (!dragged) return;
          view = { ...view, x: drag.x - dx / drag.scaleX, y: drag.y - dy / drag.scaleY };
          apply();
        };
        const onUp = () => {
          drag = null;
          pre.classList.remove('mermaid-dragging');
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        svg.addEventListener('pointerdown', (event) => {
          if (event.button !== 0) return;
          const ctm = svg.getScreenCTM();
          drag = { clientX: event.clientX, clientY: event.clientY, x: view.x, y: view.y,
                   scaleX: (ctm && ctm.a) || 1, scaleY: (ctm && ctm.d) || 1 };
          dragged = false;
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        });
        // Capture phase on the svg runs before Mermaid's own node click handlers.
        svg.addEventListener('click', (event) => {
          if (dragged) { event.stopImmediatePropagation(); event.preventDefault(); dragged = false; }
        }, true);

        const bar = document.createElement('div');
        bar.className = 'mermaid-zoombar';
        const button = (label, title, fn) => {
          const b = document.createElement('button');
          b.type = 'button'; b.textContent = label; b.title = title;
          b.addEventListener('click', fn);
          bar.appendChild(b);
        };
        button('+', 'Zoom in', () => zoomCenter(1 / 1.3));
        button('\\u2212', 'Zoom out', () => zoomCenter(1.3));
        button('Fit', 'Show the whole diagram', () => { view = { ...base }; apply(); });
        const hint = document.createElement('span');
        hint.textContent = 'Scroll to zoom, drag to move';
        bar.appendChild(hint);
        pre.insertAdjacentElement('beforebegin', bar);
        apply();
      };

      const renderMermaid = async () => {
        const nodes = Array.from(document.querySelectorAll('pre.mermaid:not([data-processed])'));
        if (!nodes.length) return;
        try {
          const mermaid = await loadMermaid();
          await mermaid.run({ nodes });
          for (const node of nodes) enablePanZoom(node);
        } catch (err) {
          for (const node of nodes) {
            if (node.dataset.processed) continue;
            node.dataset.processed = 'error';
            const box = document.createElement('div');
            box.className = 'mermaid-error';
            box.textContent = 'This diagram could not be drawn: ' + String((err && err.message) || err);
            node.insertAdjacentElement('beforebegin', box);
          }
        }
      };
      document.addEventListener('DOMContentLoaded', renderMermaid);
      document.addEventListener('htmx:afterSettle', renderMermaid);

      // Mermaid's click callback only receives the node id, so remember which diagram the pointer went down in.
      let lastDiagram = null;
      document.addEventListener('mousedown', (event) => {
        const target = event.target instanceof Element ? event.target : null;
        lastDiagram = target ? target.closest('pre.mermaid') : null;
      }, true);

      window.wfMermaidClick = async (nodeId) => {
        const diagram = lastDiagram;
        const wrapper = diagram && diagram.closest('[data-actions]');
        if (!wrapper) return;
        const config = parseActions(wrapper.dataset.actions);
        const actionOrActions = config.node_click;
        if (!actionOrActions) return;

        const raw = String(nodeId);
        const prefix = diagram.dataset.nodePrefix;
        const id = prefix !== undefined
          ? (raw.startsWith(prefix) ? raw.slice(prefix.length) : raw)
          : raw.replace(/^[A-Za-z_]+(?=[0-9]+$)/, '');
        const rowData = { id, node: raw };
        const event = { type: 'click', target: diagram, preventDefault() {} };

        for (const action of (Array.isArray(actionOrActions) ? actionOrActions : [actionOrActions])) {
          const resolvedAction = resolvePlaceholders(action, rowData);
          const handled = await window.__actionHandlers(resolvedAction, {
            rowData, elementContext: {}, wrapper, event, getActionValue, applySwap, refreshComponents
          });
          if (handled === 'stop') return;
        }
      };
`;
