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
        + '.mermaid-error{padding:8px 12px;color:#a33;border:1px solid #e3b4b4;border-radius:4px;}';
      document.head.appendChild(mermaidStyle);

      const renderMermaid = async () => {
        const nodes = Array.from(document.querySelectorAll('pre.mermaid:not([data-processed])'));
        if (!nodes.length) return;
        try {
          const mermaid = await loadMermaid();
          await mermaid.run({ nodes });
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
