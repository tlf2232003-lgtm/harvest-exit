(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.HarvestExit = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CONFIG = {
    isPro: false,
    proPriceUsd: 15,
    freeExportLimit: 200,
    unlockPrefix: 'HARV-PRO-'
  };

  // Public Harvest base "starting from" seat rates (verified from getHarvest.com/pricing)
  const HARVEST_BASE_RATES = {
    teams_annual: { label: 'Teams (Annual — starting from $9/seat/mo)', perSeatMo: 9.00 },
    teams_monthly: { label: 'Teams (Monthly — starting from $11/seat/mo)', perSeatMo: 11.00 },
    enterprise_annual: { label: 'Enterprise (Annual — starting from $14/seat/mo)', perSeatMo: 14.00 },
    enterprise_monthly: { label: 'Enterprise (Monthly — starting from $17.50/seat/mo)', perSeatMo: 17.50 }
  };

  // All alternative rates are 100% user-editable placeholders — never locked as guaranteed quotes
  const DEFAULT_ALTERNATIVES = [
    { id: 'clockify', name: 'Clockify (Editable Quote)', perSeatMo: 5.49, flatMo: 0 },
    { id: 'toggl', name: 'Toggl Track (Editable Quote)', perSeatMo: 9.00, flatMo: 0 },
    { id: 'kimai', name: 'Kimai Self-Hosted (VPS Flat Cost)', perSeatMo: 0.00, flatMo: 15.00 },
    { id: 'custom', name: 'Custom Alternative (Editable)', perSeatMo: 6.00, flatMo: 0 }
  ];

  // Synthetic example Harvest Time Report CSV (100% example data)
  const SAMPLE_CSV = [
    'Date,Client,Project,Project Code,Task,Notes,Hours,Billable?,Invoiced?,First Name,Last Name',
    '2026-12-02,Acme Retail,Website Redesign,ACM-01,Frontend Dev,"Hero section",6.5,Yes,No,Alex,Chen',
    '2026-12-03,Acme Retail,Website Redesign,ACM-01,Design Review,"Sync call",1.5,Yes,No,Sam,Patel',
    '2026-12-04,Acme Retail,Quick Banner Fix,ACM-02,Graphic Design,"1-off banner",0.75,Yes,Yes,Sam,Patel',
    '2026-12-08,Beacon Health,Q4 Retainer,BCH-10,Backend API,"Auth endpoints",14.0,Yes,No,Alex,Chen',
    '2026-12-10,Beacon Health,Legacy Audit,BCH-11,Consulting,"Brief check",0.5,Yes,No,Jordan,Lee',
    '2026-12-12,Northstar Labs,Mobile App v2,NST-04,iOS Build,"Sprint 12",18.5,Yes,No,Jordan,Lee',
    '2026-12-15,Northstar Labs,Internal QA Ping,NST-05,QA Testing,"Smoke test",1.0,No,No,Taylor,Kim',
    '2026-12-18,Orbit Logistics,ERP Integration,ORB-01,Data Pipeline,"CSV sync",11.0,Yes,Yes,Alex,Chen',
    '2026-12-20,Orbit Logistics,Ad-hoc Support,ORB-02,Support,"Quick ticket",0.5,Yes,No,Taylor,Kim'
  ].join('\n');

  function parseCSV(text) {
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    const src = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      if (inQuotes) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else field += ch;
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === ',') { row.push(field.trim()); field = ''; }
        else if (ch === '\n') {
          row.push(field.trim());
          if (row.some(function (x) { return x !== ''; })) rows.push(row);
          row = []; field = '';
        } else field += ch;
      }
    }
    row.push(field.trim());
    if (row.some(function (x) { return x !== ''; })) rows.push(row);
    if (rows.length < 2) return [];
    const headers = rows[0].map(function (h) {
      return h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
    });
    return rows.slice(1).map(function (r) {
      const obj = {};
      headers.forEach(function (h, idx) { obj[h] = r[idx] || ''; });
      return obj;
    });
  }

  function analyzeTimeCsv(rawRows, opts) {
    const lowHourThreshold = Number.isFinite(opts && opts.lowHourThreshold) ? opts.lowHourThreshold : 2.0;
    const clients = new Set();
    const projectsMap = {};
    const tasks = new Set();
    const people = new Set();
    let totalHours = 0;
    let billableHours = 0;
    let invoicedRows = 0;

    const normalized = rawRows.map(function (r) {
      const date = r.date || r.spent_date || '';
      const client = r.client || r.client_name || '(No Client)';
      const project = r.project || r.project_name || '(No Project)';
      const task = r.task || r.task_name || '(No Task)';
      const person = [r.first_name, r.last_name].filter(Boolean).join(' ') || r.user || r.person || 'Team Member';
      const hours = parseFloat(String(r.hours || r.rounded_hours || '0').replace(/[^0-9.\-]/g, '')) || 0;
      const billable = /^y|true|1/i.test(String(r.billable || r.is_billable || ''));
      const invoiced = /^y|true|1/i.test(String(r.invoiced || r.is_invoiced || ''));
      const notes = r.notes || r.description || '';

      if (hours > 0) {
        clients.add(client);
        tasks.add(task);
        people.add(person);
        totalHours += hours;
        if (billable) billableHours += hours;
        if (invoiced) invoicedRows++;

        const pKey = client + ' :: ' + project;
        if (!projectsMap[pKey]) {
          projectsMap[pKey] = { client: client, project: project, hours: 0, entries: 0, tasks: new Set(), people: new Set() };
        }
        projectsMap[pKey].hours += hours;
        projectsMap[pKey].entries += 1;
        projectsMap[pKey].tasks.add(task);
        projectsMap[pKey].people.add(person);
      }

      return {
        date: date, client: client, project: project, task: task,
        person: person, hours: hours, billable: billable, invoiced: invoiced, notes: notes
      };
    });

    const projects = Object.values(projectsMap).map(function (p) {
      return {
        client: p.client,
        project: p.project,
        hours: +p.hours.toFixed(2),
        entries: p.entries,
        taskCount: p.tasks.size,
        seatCount: p.people.size,
        lowHourCandidate: p.hours < lowHourThreshold
      };
    }).sort(function (a, b) { return a.hours - b.hours; });

    return {
      rows: normalized,
      projects: projects,
      summary: {
        totalEntries: normalized.length,
        activeClients: clients.size,
        activeProjects: projects.length,
        activeTasks: tasks.size,
        activeSeats: people.size,
        totalHours: +totalHours.toFixed(2),
        billableHours: +billableHours.toFixed(2),
        invoicedEntries: invoicedRows,
        lowHourProjects: projects.filter(function (p) { return p.lowHourCandidate; }).length
      }
    };
  }

  function compareCosts(seats, planKey, usageMonthlyUsd, alternatives) {
    const nSeats = Math.max(1, Math.round(Number(seats) || 1));
    const plan = HARVEST_BASE_RATES[planKey] || HARVEST_BASE_RATES.teams_annual;
    const usage = Math.max(0, Number(usageMonthlyUsd) || 0);

    const harvestBaseMo = +(nSeats * plan.perSeatMo).toFixed(2);
    const harvestTotalMo = +(harvestBaseMo + usage).toFixed(2);
    const harvestAnnual = +(harvestTotalMo * 12).toFixed(2);
    const harvest3Yr = +(harvestAnnual * 3).toFixed(2);

    const rows = (alternatives || DEFAULT_ALTERNATIVES).map(function (alt) {
      const mo = +(nSeats * (Number(alt.perSeatMo) || 0) + (Number(alt.flatMo) || 0)).toFixed(2);
      const yr1 = +(mo * 12).toFixed(2);
      const yr3 = +(yr1 * 3).toFixed(2);
      return {
        id: alt.id,
        name: alt.name,
        perSeatMo: Number(alt.perSeatMo) || 0,
        flatMo: Number(alt.flatMo) || 0,
        monthly: mo,
        annual: yr1,
        threeYear: yr3,
        annualSavingsVsHarvest: +(harvestAnnual - yr1).toFixed(2),
        threeYearSavingsVsHarvest: +(harvest3Yr - yr3).toFixed(2)
      };
    });

    return {
      seats: nSeats,
      planLabel: plan.label,
      harvestBaseMo: harvestBaseMo,
      harvestUsageMo: usage,
      harvestTotalMo: harvestTotalMo,
      harvestAnnual: harvestAnnual,
      harvest3Yr: harvest3Yr,
      alternatives: rows
    };
  }

  function csvEscape(v) {
    const s = String(v === undefined || v === null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function buildNormalizedExportCsv(analysis, isPro) {
    const limit = isPro ? analysis.rows.length : Math.min(analysis.rows.length, CONFIG.freeExportLimit);
    const lines = ['Date,Client,Project,Task,User,Hours,Billable,Notes'];
    analysis.rows.slice(0, limit).forEach(function (r) {
      lines.push([r.date, r.client, r.project, r.task, r.person, r.hours.toFixed(2), r.billable ? 'Yes' : 'No', r.notes].map(csvEscape).join(','));
    });
    return lines.join('\n');
  }

  function buildSummaryMd(analysis, cost) {
    const s = analysis.summary;
    const lines = [
      '# HarvestExit — Offline Active-Usage & Renewal Cost Summary',
      '',
      '## Active Usage Counted From Uploaded CSV (Logged Time Only)',
      '- Active Seats (users with logged hours): ' + s.activeSeats,
      '- Active Clients: ' + s.activeClients,
      '- Active Projects: ' + s.activeProjects + ' (' + s.lowHourProjects + ' with <2h logged — review for future consolidation)',
      '- Active Tasks: ' + s.activeTasks,
      '- Total Logged Hours: ' + s.totalHours + 'h (' + s.billableHours + 'h billable)',
      '',
      '> Note: Per Harvest help docs, only items with logged time (or invoicing) in the billing cycle count as active; deleted or unused projects already do not count as active. Always cross-check exact Flex/Unlimited usage fees inside Harvest Settings → Billing.',
      '',
      '## 1-Year & 3-Year Cost Comparison (' + cost.seats + ' seats)',
      '- **Harvest (' + cost.planLabel + ' + $' + cost.harvestUsageMo.toFixed(2) + '/mo user-entered billing usage)**: $' + cost.harvestTotalMo.toFixed(2) + '/mo | $' + cost.harvestAnnual.toFixed(2) + '/yr | $' + cost.harvest3Yr.toFixed(2) + ' (3-yr)',
      '',
      '| Alternative (Editable) | Monthly | 1-Year | 3-Year | Est. 1-Yr Diff vs Harvest |',
      '|---|---:|---:|---:|---:|'
    ];
    cost.alternatives.forEach(function (a) {
      lines.push('| ' + a.name + ' | $' + a.monthly.toFixed(2) + ' | $' + a.annual.toFixed(2) + ' | $' + a.threeYear.toFixed(2) + ' | $' + a.annualSavingsVsHarvest.toFixed(2) + ' |');
    });
    return lines.join('\n');
  }


  return {
    CONFIG: CONFIG,
    HARVEST_BASE_RATES: HARVEST_BASE_RATES,
    DEFAULT_ALTERNATIVES: DEFAULT_ALTERNATIVES,
    SAMPLE_CSV: SAMPLE_CSV,
    parseCSV: parseCSV,
    analyzeTimeCsv: analyzeTimeCsv,
    compareCosts: compareCosts,
    buildNormalizedExportCsv: buildNormalizedExportCsv,
    buildSummaryMd: buildSummaryMd
  };
});

// Browser UI binding
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('DOMContentLoaded', function () {
    const api = window.HarvestExit;
    if (!api) return;

    const $ = function (id) { return document.getElementById(id); };
    let unlocked = (typeof window !== "undefined" && !!window.HARVEST_EXIT_CONFIG && window.HARVEST_EXIT_CONFIG.offlinePro === true);
    let alts = api.DEFAULT_ALTERNATIVES.map(function (a) { return Object.assign({}, a); });
    let lastAnalysis = null;
    let lastCost = null;

    function renderAltsAndCost() {
      const seats = parseInt($('optSeats').value, 10) || 1;
      const planKey = $('optPlan').value;
      const usageMo = parseFloat($('optUsageMo').value) || 0;
      lastCost = api.compareCosts(seats, planKey, usageMo, alts);

      $('harvestSummaryLine').innerHTML =
        '<strong>Harvest Estimated Total:</strong> $' + lastCost.harvestTotalMo.toFixed(2) + '/mo ($' +
        lastCost.harvestBaseMo.toFixed(2) + ' base + $' + lastCost.harvestUsageMo.toFixed(2) + ' your Billing usage) — <strong>$' +
        lastCost.harvestAnnual.toFixed(2) + '/yr</strong> ($' + lastCost.harvest3Yr.toFixed(2) + ' over 3 yrs)';

      const tbody = $('altTableBody');
      tbody.innerHTML = '';
      lastCost.alternatives.forEach(function (a, idx) {
        const tr = document.createElement('tr');
        const diffColor = a.annualSavingsVsHarvest >= 0 ? '#34d399' : '#f87171';
        tr.innerHTML =
          '<td><strong>' + a.name + '</strong></td>' +
          '<td class="num"><input type="number" step="0.01" data-idx="' + idx + '" data-k="perSeatMo" value="' + a.perSeatMo.toFixed(2) + '"></td>' +
          '<td class="num"><input type="number" step="1" data-idx="' + idx + '" data-k="flatMo" value="' + a.flatMo.toFixed(2) + '"></td>' +
          '<td class="num">$' + a.annual.toFixed(2) + '</td>' +
          '<td class="num">$' + a.threeYear.toFixed(2) + '</td>' +
          '<td class="num" style="color:' + diffColor + '"><strong>' + (a.annualSavingsVsHarvest >= 0 ? '+' : '-') + '$' + Math.abs(a.annualSavingsVsHarvest).toFixed(2) + '/yr</strong></td>';
        tbody.appendChild(tr);
      });
      tbody.querySelectorAll('input').forEach(function (inp) {
        inp.addEventListener('change', function () {
          const i = parseInt(inp.getAttribute('data-idx'), 10);
          const k = inp.getAttribute('data-k');
          const v = parseFloat(inp.value);
          if (Number.isFinite(v)) {
            alts[i][k] = v;
            renderAltsAndCost();
          }
        });
      });
    }

    function runAudit() {
      const txt = $('csvInput').value.trim();
      if (!txt) { renderAltsAndCost(); return; }
      const raw = api.parseCSV(txt);
      lastAnalysis = api.analyzeTimeCsv(raw, { lowHourThreshold: 2.0 });
      const s = lastAnalysis.summary;

      $('statSeats').textContent = s.activeSeats;
      $('statClients').textContent = s.activeClients;
      $('statProjects').textContent = s.activeProjects;
      $('statTasks').textContent = s.activeTasks;
      $('statHours').textContent = s.totalHours.toFixed(1) + 'h';
      if (s.activeSeats > 0) $('optSeats').value = s.activeSeats;

      const tbody = $('projTableBody');
      tbody.innerHTML = '';
      lastAnalysis.projects.forEach(function (p) {
        const tr = document.createElement('tr');
        tr.innerHTML =
          '<td>' + p.client + '</td>' +
          '<td><strong>' + p.project + '</strong></td>' +
          '<td class="num">' + p.hours.toFixed(2) + 'h</td>' +
          '<td class="num">' + p.entries + '</td>' +
          '<td class="num">' + p.taskCount + '</td>' +
          '<td><span class="pill ' + (p.lowHourCandidate ? 'low' : 'ok') + '">' + (p.lowHourCandidate ? 'LOW HOURS (<2h)' : 'CORE ACTIVE') + '</span></td>';
        tbody.appendChild(tr);
      });

      renderAltsAndCost();
    }

    function downloadText(name, content, mime) {
      const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }

    $('btnSample').addEventListener('click', function () {
      $('csvInput').value = api.SAMPLE_CSV;
      runAudit();
    });
    $('btnAudit').addEventListener('click', runAudit);
    ['optSeats', 'optPlan', 'optUsageMo'].forEach(function (id) {
      $(id).addEventListener('change', renderAltsAndCost);
    });

    $('fileInput').addEventListener('change', function () {
      const f = this.files && this.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = function () {
        $('csvInput').value = String(reader.result || '');
        runAudit();
      };
      reader.readAsText(f);
    });

    $('btnExportCsv').addEventListener('click', function () {
      if (!lastAnalysis) runAudit();
      if (!lastAnalysis) return;
      downloadText(unlocked ? 'harvest-normalized-pro-all.csv' : 'harvest-normalized-free-200.csv', api.buildNormalizedExportCsv(lastAnalysis, unlocked), 'text/csv;charset=utf-8');
    });
    $('btnExportMd').addEventListener('click', function () {
      if (!lastAnalysis) runAudit();
      if (!lastAnalysis || !lastCost) return;
      downloadText('harvest-exit-audit.md', api.buildSummaryMd(lastAnalysis, lastCost), 'text/markdown;charset=utf-8');
    });



    renderAltsAndCost();
  });
}

;(function () {
  function renderProPurchase() {
    var cfg = window.HARVEST_EXIT_CONFIG || {};
    var box = document.getElementById("pro-purchase");
    if (!box) return;
    var price = cfg.proPriceLabel || ("$" + (cfg.proPriceUsd || cfg.priceUsd));
    if (!/one[ -]?time/i.test(price)) price += " one-time";
    document.getElementById("pro-purchase-price").textContent = price;
    var target = document.getElementById("pro-checkout");
    target.textContent = "";
    var url = typeof cfg.checkoutUrl === "string" ? cfg.checkoutUrl.trim() : "";
    if (url && /^https:\/\//i.test(url)) {
      var link = document.createElement("a");
      link.id = "pro-get-link";
      link.className = "btn";
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.textContent = "Get Pro";
      target.appendChild(link);
    } else {
      target.textContent = "Coming soon on SellApp";
    }
    if (cfg.offlinePro === true) {
      target.textContent = "You are using the Pro offline package.";
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", renderProPurchase);
  else renderProPurchase();
})();
