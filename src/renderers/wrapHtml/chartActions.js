// Charts for every app-engine app (task 1086), drawn with Apache ECharts the way mermaidActions draws diagrams.
//
// Any element with class wf-chart on the page, or in a component swapped in later, is drawn. ECharts is loaded from
// the CDN on first use only. A template puts the chart spec (JSON) in data-chart; Handlebars escaping is fine:
//   <div class="wf-chart" data-chart="{{spec}}"></div>
//
// The spec is rows plus a few column names, so a chart is mostly a SQL query (build it with jsonb_build_object):
//   type       bar (default) | line | area | hbar | pie
//   rows       array of row objects
//   x          column holding the category (x axis; the label for pie)
//   y          column holding the value, or an array of columns (one series each)
//   series_by  optional column whose values become the series (long rows: x, series_by, y); missing points are 0
//   stack      true stacks the series (bar, line, area, hbar)
//   title, y_name, height (px, default 360)
//   option     optional ECharts option merged over the built one (top-level keys); with no rows it is used as is
//
// Clicks are data, like row clicks: a click on a bar, point or slice runs the enclosing component's "point_click"
// actions with {{x}} (category), {{series}}, {{value}}, plus every field of the matching row. A click elsewhere in a
// category's column (not on a bar or point) picks the whole category: {{x}} set, {{series}} and {{value}} empty. E.g.
//   { "point_click": { "action": "setVals", "values": { "chart_week": "{{x}}" }, "refresh": ["activity-detail"] } }
//
// Runs inside wrapHtml's page script, after actionEngine.js, so parseActions, resolvePlaceholders, getActionValue,
// applySwap and refreshComponents are in scope.
export const chartActionsCode = `
      const ECHARTS_SRC = 'https://cdn.jsdelivr.net/npm/echarts@5.5.1/dist/echarts.min.js';
      let echartsLoading = null;
      const loadEcharts = () => {
        if (window.echarts) return Promise.resolve(window.echarts);
        if (!echartsLoading) {
          echartsLoading = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = ECHARTS_SRC;
            script.onload = () => resolve(window.echarts);
            script.onerror = () => { echartsLoading = null; reject(new Error('the ECharts library did not load')); };
            document.head.appendChild(script);
          });
        }
        return echartsLoading;
      };

      const chartStyle = document.createElement('style');
      chartStyle.textContent = '.wf-chart{width:100%;min-height:200px;}'
        + '.wf-chart-error{padding:8px 12px;color:#a33;border:1px solid #e3b4b4;border-radius:4px;}';
      document.head.appendChild(chartStyle);

      const chartInstances = new Set();

      // Rows plus column names -> an ECharts option. Exposed as window.wfChartOption for testing in the console.
      const buildChartOption = (spec) => {
        const rows = Array.isArray(spec.rows) ? spec.rows : [];
        if (!rows.length && spec.option) return spec.option;
        const type = spec.type || 'bar';
        const x = spec.x;
        const yCols = Array.isArray(spec.y) ? spec.y : [spec.y];
        const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
        const option = { tooltip: {}, grid: { left: 12, right: 24, top: spec.title ? 48 : 24, bottom: 12, containLabel: true } };
        if (spec.title) option.title = { text: spec.title, left: 'center', textStyle: { fontSize: 14 } };

        if (type === 'pie') {
          option.tooltip = { trigger: 'item' };
          option.series = [{ type: 'pie', radius: ['35%', '70%'],
            data: rows.map((r) => ({ name: String(r[x]), value: num(r[yCols[0]]) })) }];
        } else {
          const categories = [];
          for (const r of rows) { const c = String(r[x]); if (!categories.includes(c)) categories.push(c); }
          let series;
          if (spec.series_by) {
            const groups = [];
            for (const r of rows) { const g = String(r[spec.series_by]); if (!groups.includes(g)) groups.push(g); }
            series = groups.map((g) => ({ name: g, data: categories.map((c) => rows
              .filter((r) => String(r[x]) === c && String(r[spec.series_by]) === g)
              .reduce((sum, r) => sum + num(r[yCols[0]]), 0)) }));
          } else {
            series = yCols.map((col) => ({ name: col, data: categories.map((c) => {
              const r = rows.find((row) => String(row[x]) === c);
              return r ? num(r[col]) : 0;
            }) }));
          }
          const seriesType = type === 'line' || type === 'area' ? 'line' : 'bar';
          for (const s of series) {
            s.type = seriesType;
            if (spec.stack) s.stack = 'total';
            if (type === 'area') s.areaStyle = {};
            if (seriesType === 'line') s.triggerLineEvent = true;   // lines and area bands are clickable, not just points
            // Hovering a legend entry or a series dims the others, so one series stands out.
            s.emphasis = { focus: 'series' };
          }
          option.series = series;
          option.tooltip = { trigger: 'axis', axisPointer: { type: seriesType === 'bar' ? 'shadow' : 'line' }, confine: true };
          const catAxis = { type: 'category', data: categories };
          const valAxis = { type: 'value', name: spec.y_name || '' };
          if (type === 'hbar') { catAxis.inverse = true; option.yAxis = catAxis; option.xAxis = valAxis; }
          else { option.xAxis = catAxis; option.yAxis = valAxis; }
          if (series.length > 1) {
            option.legend = { type: 'scroll', bottom: 0 };
            option.grid.bottom = 36;
          }
        }
        if (spec.option && typeof spec.option === 'object') {
          for (const [key, val] of Object.entries(spec.option)) {
            option[key] = val && typeof val === 'object' && !Array.isArray(val) && option[key] && typeof option[key] === 'object'
              ? { ...option[key], ...val } : val;
          }
        }
        return option;
      };
      window.wfChartOption = buildChartOption;

      const chartError = (el, message) => {
        el.dataset.processed = 'error';
        const box = document.createElement('div');
        box.className = 'wf-chart-error';
        box.textContent = 'This chart could not be drawn: ' + message;
        el.insertAdjacentElement('beforebegin', box);
      };

      const chartClick = async (el, spec, params) => {
        const wrapper = el.closest('[data-actions]');
        if (!wrapper) return;
        const actionOrActions = parseActions(wrapper.dataset.actions).point_click;
        if (!actionOrActions) return;
        const rows = Array.isArray(spec.rows) ? spec.rows : [];
        const name = String(params.name);
        const match = params.seriesName === '' ? {} : rows.find((r) => String(r[spec.x]) === name
          && (!spec.series_by || String(r[spec.series_by]) === String(params.seriesName))) || {};
        const rowData = { ...match, x: name, series: params.seriesName, value: Array.isArray(params.value) ? params.value[1] : params.value };
        const event = { type: 'click', target: el, preventDefault() {} };
        for (const action of (Array.isArray(actionOrActions) ? actionOrActions : [actionOrActions])) {
          const resolvedAction = resolvePlaceholders(action, rowData);
          const handled = await window.__actionHandlers(resolvedAction, {
            rowData, elementContext: {}, wrapper, event, getActionValue, applySwap, refreshComponents
          });
          if (handled === 'stop') return;
        }
      };

      const renderCharts = async () => {
        // Charts swapped out by htmx are gone from the page: free them.
        for (const chart of Array.from(chartInstances)) {
          if (!chart.getDom().isConnected) { chart.dispose(); chartInstances.delete(chart); }
        }
        const nodes = Array.from(document.querySelectorAll('.wf-chart:not([data-processed])'));
        if (!nodes.length) return;
        let echarts;
        try {
          echarts = await loadEcharts();
        } catch (err) {
          for (const el of nodes) if (!el.dataset.processed) chartError(el, String((err && err.message) || err));
          return;
        }
        for (const el of nodes) {
          if (el.dataset.processed) continue;
          el.dataset.processed = 'true';
          try {
            const spec = JSON.parse(el.dataset.chart || '{}');
            if (!el.style.height) el.style.height = (Number(spec.height) || 360) + 'px';
            const chart = echarts.init(el);
            const option = buildChartOption(spec);
            chart.setOption(option);
            const catAxis = option.xAxis && option.xAxis.type === 'category' ? { axis: 'x', data: option.xAxis.data }
              : option.yAxis && option.yAxis.type === 'category' ? { axis: 'y', data: option.yAxis.data } : null;
            // The category under a pixel, or null outside the plot area.
            const categoryAt = (x, y) => {
              if (!catAxis || !chart.containPixel('grid', [x, y])) return null;
              const pos = chart.convertFromPixel({ seriesIndex: 0 }, [x, y]);
              const index = Math.round(catAxis.axis === 'x' ? pos[0] : pos[1]);
              return index >= 0 && index < catAxis.data.length ? catAxis.data[index] : null;
            };
            chart.on('click', (params) => {
              // A click on a line or an area band (not on a point) carries no category: take it from the pixel.
              if ((params.name === undefined || params.name === '') && params.event) {
                const name = categoryAt(params.event.offsetX, params.event.offsetY);
                if (name === null) return;
                params = { ...params, name, value: null };
              }
              chartClick(el, spec, params);
            });
            // A click in a category's column but not on a bar, point or band picks the whole category: {{series}} is ''.
            if (catAxis && spec.type !== 'pie') {
              chart.getZr().on('click', (zrEvent) => {
                if (zrEvent.target) return;   // on a series shape: the series click above handles it
                const name = categoryAt(zrEvent.offsetX, zrEvent.offsetY);
                if (name === null) return;
                chartClick(el, { ...spec, series_by: null }, { name, seriesName: '', value: null });
              });
            }
            chartInstances.add(chart);
          } catch (err) {
            chartError(el, String((err && err.message) || err));
          }
        }
      };
      document.addEventListener('DOMContentLoaded', renderCharts);
      document.addEventListener('htmx:afterSettle', renderCharts);
      window.addEventListener('resize', () => { for (const chart of chartInstances) chart.resize(); });
`;
