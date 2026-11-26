// ==========================================================================
// CHART THEME — Institutional Chart.js Palette & Accessibility Engine
// SUCCESS ACADEMY — Design System V3.0 ("From Classrooms to Careers")
// ==========================================================================

const registeredCharts = new Set();

/**
 * Returns current computed design token colors for Chart.js rendering.
 */
export function getChartColors() {
  const root = document.documentElement;
  const cs = getComputedStyle(root);

  const chart1 = cs.getPropertyValue("--chart-1").trim() || "#10a873";
  const chart2 = cs.getPropertyValue("--chart-2").trim() || "#0e9fa1";
  const chart3 = cs.getPropertyValue("--chart-3").trim() || "#0a7a6e";
  const chart4 = cs.getPropertyValue("--chart-4").trim() || "#071a17";
  const chart5 = cs.getPropertyValue("--chart-5").trim() || "#1f7a78";
  const chart6 = cs.getPropertyValue("--chart-6").trim() || "#b42318";

  return {
    primary: cs.getPropertyValue("--c-primary").trim() || "#10a873",
    primaryStrong: cs.getPropertyValue("--c-primary-strong").trim() || "#0a7a6e",
    teal: cs.getPropertyValue("--c-teal").trim() || "#0e9fa1",
    forest: cs.getPropertyValue("--c-forest").trim() || "#071a17",
    text: cs.getPropertyValue("--c-text").trim() || "#071a17",
    textSecondary: cs.getPropertyValue("--c-text-secondary").trim() || "#33433f",
    textMuted: cs.getPropertyValue("--c-text-muted").trim() || "#596561",
    border: cs.getPropertyValue("--c-border").trim() || "rgba(7,26,23,0.12)",
    surfaceCard: cs.getPropertyValue("--surface-card").trim() || "#ffffff",
    surface0: cs.getPropertyValue("--surface-0").trim() || "#ffffff",
    chart1,
    chart2,
    chart3,
    chart4,
    chart5,
    chart6,
    series: [chart1, chart2, chart3, chart5, chart4, chart6],
    // Institutional 10-tier gradient for grades A+ to F (Primary -> Teal -> Forest -> Danger)
    gradePalette: [
      "#10A873", // A+ (Primary Accent)
      "#0E9FA1", // A  (Teal)
      "#0A7A6E", // B+ (Primary Strong)
      "#155E75", // B  (Deep Teal)
      "#1E3A8A", // C+ (Academic Navy)
      "#3B82F6", // C  (Blue)
      "#945700", // D+ (Warning)
      "#D97706", // D  (Amber)
      "#DC2626", // E  (Danger Bright)
      "#B42318"  // F  (Danger Strong)
    ]
  };
}

/**
 * Creates standardized Chart.js options adhering to typography and contrast.
 */
export function getStandardChartOptions({
  showLegend = false,
  yMin = 0,
  yMax = null,
  stepSize = null,
  yCallback = null
} = {}) {
  const colors = getChartColors();

  return {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: {
        display: showLegend,
        labels: {
          color: colors.textSecondary,
          font: { family: "Montserrat, sans-serif", size: 12, weight: 600 }
        }
      },
      tooltip: {
        backgroundColor: colors.forest,
        titleColor: "#FFFFFF",
        bodyColor: "#FFFFFF",
        titleFont: { family: "Montserrat, sans-serif", size: 12, weight: 700 },
        bodyFont: { family: "Montserrat, sans-serif", size: 12 },
        padding: 10,
        cornerRadius: 8,
        displayColors: false
      }
    },
    scales: {
      x: {
        grid: { display: false },
        ticks: {
          color: colors.textMuted,
          font: { family: "Montserrat, sans-serif", size: 11, weight: 500 }
        }
      },
      y: {
        beginAtZero: yMin === 0,
        min: yMin,
        max: yMax,
        grid: {
          color: colors.border,
          drawBorder: false
        },
        ticks: {
          color: colors.textMuted,
          font: { family: "Montserrat, sans-serif", size: 11 },
          stepSize: stepSize,
          callback: yCallback || ((v) => v)
        }
      }
    }
  };
}

/**
 * Injects or updates an accessible screen-reader summary table for a chart canvas.
 * @param {HTMLCanvasElement} canvasEl
 * @param {string[]} headers
 * @param {Array<Array<string|number>>} rows
 * @param {string} caption
 */
export function renderScreenReaderChartTable(canvasEl, headers = [], rows = [], caption = "Chart Data") {
  if (!canvasEl) return;
  const parent = canvasEl.parentElement;
  if (!parent) return;

  let srContainer = parent.querySelector(".sr-chart-table");
  if (!srContainer) {
    srContainer = document.createElement("div");
    srContainer.className = "sr-chart-table sr-only";
    // Visually hidden styles
    srContainer.style.position = "absolute";
    srContainer.style.width = "1px";
    srContainer.style.height = "1px";
    srContainer.style.padding = "0";
    srContainer.style.margin = "-1px";
    srContainer.style.overflow = "hidden";
    srContainer.style.clip = "rect(0, 0, 0, 0)";
    srContainer.style.whiteSpace = "nowrap";
    srContainer.style.border = "0";
    parent.appendChild(srContainer);
  }

  const thHtml = headers.map((h) => `<th>${h}</th>`).join("");
  const trHtml = rows
    .map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`)
    .join("");

  srContainer.innerHTML = `
    <table>
      <caption>${caption}</caption>
      <thead><tr>${thHtml}</tr></thead>
      <tbody>${trHtml}</tbody>
    </table>
  `;
}

/**
 * Registers a chart instance to dynamically re-theme when light/dark theme switches.
 * @param {Object} chartInstance
 * @param {Function} updateFn - Called with (chart, colors) to update dataset colors
 */
export function registerChartTheme(chartInstance, updateFn) {
  if (!chartInstance) return;
  registeredCharts.add({ chart: chartInstance, updateFn });
}

// Global listener for theme changes
if (typeof window !== "undefined") {
  window.addEventListener("themechange", () => {
    const colors = getChartColors();
    registeredCharts.forEach((entry) => {
      try {
        if (entry.chart && !entry.chart.destroyed) {
          if (typeof entry.updateFn === "function") {
            entry.updateFn(entry.chart, colors);
          }
          entry.chart.update();
        } else {
          registeredCharts.delete(entry);
        }
      } catch (err) {
        registeredCharts.delete(entry);
      }
    });
  });
}
