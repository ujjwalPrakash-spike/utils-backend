(function () {
  const raw = window.DOCKSTATION_DEMO;
  if (!raw) {
    document.getElementById('app').innerHTML =
      '<div class="card">Missing <code>demo-week.js</code>. Run <code>npx ts-node -r tsconfig-paths/register scripts/generate-demo-week.ts</code>.</div>';
    return;
  }

  const state = {
    screen: 'home',
    viewport: 'desktop',
    privacy: false,
    emptyMode: false,
    simState: 'normal', // normal | retry_wait | stale
    calendarWorkspace: 'all',
    ceGeo4WorkbookDone: 17,
    ceGeo4LecturesDone: 4,
    ceGeo5RevisionStatus: 'pending',
    dsaUniqueSolved: raw.placementSummary.uniqueSolvedCount,
    rheaDueCount: 0,
    rheaLunchConfirmed: true,
    hagenFridayApproved: false,
    lastMessage: '',
  };

  const ART_ENGINEERING = `<svg class="hero-art" viewBox="0 0 120 96" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <rect x="4" y="8" width="112" height="80" rx="12" fill="#DCD6F7" stroke="#A6B1E1" stroke-width="2"/>
    <path d="M18 70C34 54 52 60 68 46C84 32 96 38 104 28" stroke="#424874" stroke-width="3" stroke-linecap="round"/>
    <path d="M18 76H104" stroke="#424874" stroke-width="2" stroke-dasharray="4 4"/>
    <circle cx="68" cy="46" r="5" fill="#424874"/>
    <path d="M44 20L56 44M44 20L32 44M36 36H52" stroke="#424874" stroke-width="2.5" stroke-linecap="round"/>
  </svg>`;

  const ART_CAFE = `<svg class="hero-art" viewBox="0 0 120 96" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <rect x="4" y="8" width="112" height="80" rx="12" fill="#DCD6F7" stroke="#A6B1E1" stroke-width="2"/>
    <rect x="34" y="42" width="42" height="28" rx="8" fill="#FFFFFF" stroke="#424874" stroke-width="2.5"/>
    <path d="M76 48H84C88 48 90 51 90 55C90 59 88 62 84 62H76" stroke="#424874" stroke-width="2.5"/>
    <path d="M26 74H94" stroke="#424874" stroke-width="3" stroke-linecap="round"/>
    <path d="M46 34C46 29 50 29 50 24M58 34C58 29 62 29 62 24" stroke="#424874" stroke-width="2" stroke-linecap="round"/>
  </svg>`;

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function redact(text, fallback) {
    return state.privacy ? fallback : text;
  }

  function renderToolbar() {
    const tb = document.getElementById('toolbar');
    tb.innerHTML = `
      <div class="toolbar-group">
        <strong>Dockstation Phase 6 Prototype</strong>
        <button data-vp="desktop" class="${state.viewport === 'desktop' ? 'active' : ''}">Desktop</button>
        <button data-vp="phone-390" class="${state.viewport === 'phone-390' ? 'active' : ''}">Phone 390px</button>
        <button data-vp="phone-360" class="${state.viewport === 'phone-360' ? 'active' : ''}">Phone 360px</button>
      </div>
      <div class="toolbar-group">
        <button id="toggle-privacy" class="${state.privacy ? 'active' : ''}">Privacy: ${state.privacy ? 'ON' : 'OFF'}</button>
        <button id="toggle-empty" class="${state.emptyMode ? 'active' : ''}">Empty State: ${state.emptyMode ? 'ON' : 'OFF'}</button>
        <button id="toggle-sim" class="${state.simState !== 'normal' ? 'active' : ''}">Sim: ${state.simState}</button>
      </div>
    `;
    tb.querySelectorAll('[data-vp]').forEach((btn) => {
      btn.onclick = () => {
        state.viewport = btn.getAttribute('data-vp');
        render();
      };
    });
    document.getElementById('toggle-privacy').onclick = () => {
      state.privacy = !state.privacy;
      render();
    };
    document.getElementById('toggle-empty').onclick = () => {
      state.emptyMode = !state.emptyMode;
      render();
    };
    document.getElementById('toggle-sim').onclick = () => {
      const order = ['normal', 'retry_wait', 'stale'];
      state.simState = order[(order.indexOf(state.simState) + 1) % order.length];
      render();
    };
  }

  function renderNav() {
    const tabs = [
      ['login', 'Sign In'],
      ['home', 'Home'],
      ['ce', 'CE Prep'],
      ['calendar', 'Calendar'],
      ['placement', 'Placement'],
      ['social', 'Social'],
      ['hagen', 'Hagen & Review'],
    ];
    return `
      <nav class="app-nav" aria-label="Primary">
        <span class="brand">Dockstation</span>
        <div class="nav-tabs">
          ${tabs
            .map(
              ([id, label]) =>
                `<button data-screen="${id}" class="${state.screen === id ? 'active' : ''}">${label}</button>`,
            )
            .join('')}
        </div>
      </nav>
    `;
  }

  function renderLogin() {
    return `
      <div class="card" style="max-width:420px;margin:24px auto;">
        <div class="hero">
          <div>
            <h1>Welcome back</h1>
            <p class="meta">Single-owner local installation. Session cookie is HttpOnly + SameSite=Lax.</p>
          </div>
        </div>
        <div class="field">
          <label for="owner-pw">Owner Password</label>
          <input id="owner-pw" type="password" value="demo-week-owner-pass" />
        </div>
        <button class="btn btn-primary" id="btn-signin" style="width:100%;">Unlock Dockstation</button>
        <p class="meta" style="margin-top:10px;">POST /auth/login · Rate-limited · Cache-Control: no-store</p>
      </div>
    `;
  }

  function renderHome() {
    if (state.emptyMode) {
      return `
        <div class="card">
          <h1>The Week Ahead</h1>
          <p class="meta">As of ${esc(raw.asOfDate)} (Asia/Kolkata)</p>
          <p>No Base Plan or chapters configured yet. Start by creating your Base Plan via <code>POST /plans/base</code>.</p>
        </div>
      `;
    }
    const wr = raw.weeklyReview;
    const ch4 = raw.ceChapter4Detail;
    const pl = raw.placementSummary;
    const soc = raw.socialHome;
    return `
      <div class="card card-accent" style="margin-bottom:16px;">
        <div class="hero">
          <div>
            <span class="badge ok">The Week Ahead · ${esc(raw.asOfDate)}</span>
            <h1 style="margin-top:6px;">${esc(ch4.title)}</h1>
            <p style="margin:4px 0;"><strong>EOD Deadline:</strong> ${esc(ch4.approvedDeadline)} · <strong>Resume:</strong> Q${state.ceGeo4WorkbookDone + 1} (${state.ceGeo4WorkbookDone}/25 workbook, ${state.ceGeo4LecturesDone}/4 lectures)</p>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">
              <button class="btn btn-primary" data-goto="ce">Resume Chapter</button>
              <button class="btn btn-ghost" data-goto="hagen">Open Weekly Briefing</button>
            </div>
          </div>
          ${ART_ENGINEERING}
        </div>
      </div>

      <div class="grid">
        <div class="card">
          <span class="badge">CE Prep · ${esc(wr.ce.verdict)}</span>
          <h3 style="margin-top:8px;">5 Readiness Levels</h3>
          <ul style="padding-left:18px;margin:6px 0;">
            ${raw.ceReadiness.levels
              .map(
                (l) =>
                  `<li><strong>${esc(l.label)}:</strong> ${esc(l.status)} <span class="meta">(${esc(l.basis)})</span></li>`,
              )
              .join('')}
          </ul>
          <p class="meta">Pending revisions: ${state.ceGeo5RevisionStatus === 'pending' ? '1 (Compaction · 2026-12-18)' : '0'}</p>
        </div>

        <div class="card">
          <span class="badge warn">Placement · ${esc(wr.placement.verdict)}</span>
          <h3 style="margin-top:8px;">Striver 4-Month Track</h3>
          <p><strong>${state.dsaUniqueSolved} / ${pl.totalProblems}</strong> unique solved · <strong>${pl.recentPacePerWeek}/wk</strong> pace (need ${pl.requiredPacePerWeek}/wk)</p>
          <p class="meta">Next: ${esc(pl.nextProblem.problemCode)} · Companion: ${esc(pl.nextCompanionMilestone.title)}</p>
          <button class="btn btn-ghost" data-goto="placement" style="margin-top:6px;">Log DSA Burst</button>
        </div>

        <div class="card">
          <span class="badge">Social · ${esc(wr.social.verdict)}</span>
          <h3 style="margin-top:8px;">${esc(redact(soc.pinnedPerson.name, 'Pinned Contact'))}</h3>
          <p><strong>Next confirmed:</strong> ${esc(redact('Sunday lunch', '[Redacted]'))} (${esc(soc.nextConfirmedPlan.scheduledDate)})</p>
          <p class="meta">Open promises: ${state.rheaDueCount + 1} · Study capacity unchanged</p>
          <button class="btn btn-ghost" data-goto="social" style="margin-top:6px;">Open People & Journal</button>
        </div>
      </div>
    `;
  }

  function renderCe() {
    if (state.emptyMode) {
      return `<div class="card"><h2>CE Prep</h2><p>No chapters yet. Add a chapter via <code>POST /ce/chapters</code>.</p></div>`;
    }
    const ch4 = raw.ceChapter4Detail;
    const ch5 = raw.ceChapter5Detail;
    const nextQ = state.ceGeo4WorkbookDone < 25 ? `Q${state.ceGeo4WorkbookDone + 1}` : 'Ready to confirm pass';
    return `
      <div class="card" style="margin-bottom:16px;">
        <div class="hero">
          <div>
            <span class="badge">${esc(ch4.sourceReference)}</span>
            <h2 style="margin-top:6px;">${esc(ch4.code)}: ${esc(ch4.title)}</h2>
            <p class="meta">Approved EOD Deadline: <strong>${esc(ch4.approvedDeadline)}</strong> · Confidence: <strong>${ch4.manualConfidence}/5</strong> · Next: <strong>${nextQ}</strong></p>
          </div>
          ${ART_ENGINEERING}
        </div>

        <div class="grid" style="margin-top:12px;">
          <div class="card card-accent">
            <strong>Geotech Lectures</strong>
            <p>${state.ceGeo4LecturesDone} / 4 complete</p>
          </div>
          <div class="card card-accent">
            <strong>Soil Workbook (Q1–Q25)</strong>
            <p>${state.ceGeo4WorkbookDone} / 25 solved · Next: ${nextQ}</p>
          </div>
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
          <button class="btn btn-primary" id="btn-ce-burst">Log +1 Workbook Q (Burst)</button>
          <button class="btn btn-ghost" id="btn-ce-correct">Correct -1 Workbook Q</button>
        </div>

        <details>
          <summary>Scope & Session Audit History</summary>
          <p class="meta">${esc(ch4.syllabusScope)}</p>
          <p class="meta">Latest correction preserved prior delta (5 → 4) in <code>change_events</code> without altering deadline ${esc(ch4.approvedDeadline)}.</p>
        </details>
      </div>

      <div class="card">
        <span class="badge ${state.ceGeo5RevisionStatus === 'completed' ? 'ok' : 'warn'}">Revision: ${state.ceGeo5RevisionStatus}</span>
        <h3 style="margin-top:8px;">${esc(ch5.code)}: ${esc(ch5.title)}</h3>
        <p class="meta">First-pass completed on ${esc(ch5.firstPassCompletedOn)} · Suggested revision: 2026-12-18 (0.5d)</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">
          ${
            state.ceGeo5RevisionStatus === 'pending'
              ? '<button class="btn btn-primary" id="btn-approve-rev">Approve Revision (POST /plans/proposals/:id/approve)</button>'
              : state.ceGeo5RevisionStatus === 'approved'
                ? '<button class="btn btn-primary" id="btn-complete-rev">Mark Revision Complete (POST /ce/revisions/:id/complete)</button>'
                : '<span class="badge ok">First revision completed</span>'
          }
        </div>
      </div>
    `;
  }

  function renderCalendar() {
    if (state.emptyMode) {
      return `<div class="card"><h2>Calendar</h2><p>No approved capacity horizon yet.</p></div>`;
    }
    const cal = state.calendarWorkspace === 'ce' ? raw.calendarCe : raw.calendarAll;
    const compare = raw.planCompare;
    return `
      <div class="card" style="margin-bottom:16px;">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
          <div>
            <h2>${state.calendarWorkspace === 'ce' ? 'CE Calendar' : 'Overall Calendar'} (Date Agenda)</h2>
            <p class="meta">Asia/Kolkata · Version ${cal.versionNumber} · Buffer used: ${compare.consumedContingencyDates.join(', ') || 'None'}</p>
          </div>
          <div style="display:flex;gap:6px;">
            <button class="btn ${state.calendarWorkspace === 'all' ? 'btn-primary' : 'btn-ghost'}" id="cal-all">Overall</button>
            <button class="btn ${state.calendarWorkspace === 'ce' ? 'btn-primary' : 'btn-ghost'}" id="cal-ce">CE Only</button>
          </div>
        </div>
      </div>

      ${cal.days
        .slice(0, 10)
        .map((day) => {
          const isFridayFreed = state.hagenFridayApproved && day.date === '2026-12-11';
          const items = [...day.items];
          if (state.ceGeo5RevisionStatus !== 'pending' && day.date === '2026-12-18') {
            items.push({ code: 'CE-GEO-05-REV1', title: 'Revise Compaction of Soils', allocatedUnits: 0.5 });
          }
          const socialItems = state.calendarWorkspace === 'ce' ? [] : day.socialItems ?? [];
          return `
            <div class="agenda-day">
              <div class="agenda-day-header">
                <strong>${esc(day.date)}</strong>
                <div>
                  <span class="badge ${day.purpose === 'contingency' ? 'warn' : day.purpose === 'protected_revision' ? 'ok' : ''}">${isFridayFreed ? 'unavailable (freed)' : esc(day.purpose)}</span>
                  <span class="meta">Used ${isFridayFreed ? 0 : day.usedUnits}/${isFridayFreed ? 0 : day.capacityUnits}d</span>
                </div>
              </div>
              ${
                isFridayFreed
                  ? '<p class="meta">Kept free via Hagen approval.</p>'
                  : items.length === 0 && socialItems.length === 0
                    ? '<p class="meta">No scheduled blocks.</p>'
                    : ''
              }
              ${
                !isFridayFreed
                  ? items
                      .map(
                        (it) => `<div class="agenda-item"><strong>${esc(it.code)}</strong> — ${esc(it.title)} (${it.allocatedUnits}d)</div>`,
                      )
                      .join('')
                  : ''
              }
              ${socialItems
                .map(
                  (s) => `<div class="agenda-item social"><strong>${esc(s.label)}:</strong> ${esc(redact(s.description, '[Redacted]'))} (${esc(redact(s.personName, 'Private Contact'))})</div>`,
                )
                .join('')}
            </div>
          `;
        })
        .join('')}

      <details class="card">
        <summary>Base vs Current Deadline Comparison (GET /plans/compare)</summary>
        ${compare.milestones
          .map(
            (m) => `<p class="meta"><strong>${esc(m.code)}:</strong> Agreed ${esc(m.agreedDeadline)} · Current ${esc(m.current?.dueDate)} · Completed ${esc(m.completedOn ?? 'Open')} ${m.completedLate ? `(Late by ${m.daysLate}d, Postponed: ${m.postponementCount})` : ''}</p>`,
          )
          .join('')}
      </details>
    `;
  }

  function renderPlacement() {
    const pl = raw.placementSummary;
    if (state.emptyMode) {
      return `
        <div class="card">
          <h2>Placement Prep</h2>
          <span class="badge warn">insufficient_history</span>
          <p>0 unique solves · Required pace: <strong>${pl.requiredPacePerWeek}/wk</strong> · Estimated finish: <strong>Unknown (insufficient history)</strong></p>
        </div>
      `;
    }
    return `
      <div class="card" style="margin-bottom:16px;">
        <span class="badge">Striver Sheet (Demo Fixture) · Target ${esc(pl.targetDate)}</span>
        <h2 style="margin-top:8px;">${state.dsaUniqueSolved} / ${pl.totalProblems} Unique Solved</h2>
        <div class="grid" style="margin-top:10px;">
          <div class="card card-accent">
            <strong>Measure 1: Unique Solved</strong>
            <p>${state.dsaUniqueSolved} problems (30 remaining)</p>
          </div>
          <div class="card card-accent">
            <strong>Measure 2: Flagged Revisits</strong>
            <p>${pl.qualifyingRevisitCount} independent re-solve(s)</p>
          </div>
          <div class="card card-accent">
            <strong>Measure 3: Timed Sets</strong>
            <p>${pl.qualifyingTimedSetCount} meeting target (70%)</p>
          </div>
        </div>
        <p style="margin-top:12px;"><strong>28-day Pace (incl. quiet week):</strong> ${pl.recentPacePerWeek}/wk · <strong>Required:</strong> ${pl.requiredPacePerWeek}/wk · <strong>Projected Finish:</strong> ${esc(pl.estimatedFinishDate)} (~${pl.estimatedWeeksToFinish} wks)</p>
        <p class="meta">Next: ${esc(pl.nextProblem.problemCode)} · Companion Milestone: ${esc(pl.nextCompanionMilestone.title)}</p>
        <button class="btn btn-primary" id="btn-dsa-burst" style="margin-top:8px;">Log +1 Unique Solve (POST /placement/sessions)</button>
      </div>
    `;
  }

  function renderSocial() {
    if (state.emptyMode) {
      return `<div class="card"><h2>Social Life</h2><p>Quiet week. Add a person with just a name via <code>POST /social/people</code>.</p></div>`;
    }
    const pbw = raw.socialPeopleByWeek;
    return `
      <div class="card card-accent" style="margin-bottom:16px;">
        <div class="hero">
          <div>
            <h2>Social Life & People-by-Week</h2>
            <p class="meta">One save records journal experience, closes a follow-up, and creates a plan without touching study capacity.</p>
          </div>
          ${ART_CAFE}
        </div>
      </div>

      <div class="grid">
        <div class="card">
          <h3>People-by-Week (${esc(pbw.from)} .. ${esc(pbw.to)})</h3>
          ${pbw.people
            .map(
              (p, idx) => `
              <div class="agenda-day">
                <div class="agenda-day-header">
                  <strong>${esc(redact(p.name, `Contact #${idx + 1}`))}</strong>
                  <span class="badge">${esc(p.stage ?? 'unrated')} · Due promises: ${p.name === 'Rhea' ? state.rheaDueCount : p.dueFollowUpCount}</span>
                </div>
                ${p.unscheduled.map((u) => `<p class="meta">Idea: ${esc(redact(u.description, '[Redacted]'))}</p>`).join('')}
                ${p.days.map((d) => `<div class="agenda-item social"><strong>${esc(d.date)}:</strong> ${d.items.map((i) => `${esc(i.kind)} — ${esc(redact(i.description, '[Redacted]'))}`).join(', ')}</div>`).join('')}
              </div>
            `,
            )
            .join('')}
        </div>

        <div class="card">
          <h3>Record Interaction (1 Atomic Save)</h3>
          <div class="field">
            <label for="soc-exp">Experience (Journal)</label>
            <textarea id="soc-exp" rows="2">Sent the book and confirmed lunch.</textarea>
          </div>
          <div class="field">
            <label for="soc-refl">Private Reflection (Never sent to Hagen/Calendar)</label>
            <input id="soc-refl" type="text" value="Good catch-up." />
          </div>
          <button class="btn btn-primary" id="btn-soc-save">Save Journal + Close Promise + Confirm Plan</button>
        </div>
      </div>
    `;
  }

  function renderHagen() {
    const wr = raw.weeklyReview;
    const hf = raw.hagenFriday;
    const haf = raw.hagenAlreadyFree;
    const risk = raw.protectedTargetAtRiskExample;

    return `
      <div class="card" style="margin-bottom:16px;">
        <h2>Weekly Briefing (Deterministic Facts)</h2>
        <p class="meta">Calculated at ${esc(wr.calculatedAt)} · Usable slack: <strong>${wr.overall.usableSlackDays}d</strong> · Deliberate postponements: <strong>${wr.overall.deliberatelyPostponedCount}</strong></p>
        <div class="grid" style="margin-top:8px;">
          <div class="card card-accent"><strong>CE:</strong> ${esc(wr.ce.verdict)} (Runway: ${wr.ce.revisionRunwayDays}d)</div>
          <div class="card card-accent"><strong>Placement:</strong> ${esc(wr.placement.verdict)} (${wr.placement.recentPacePerWeek ?? 0}/wk vs ${wr.placement.requiredPacePerWeek}/wk)</div>
          <div class="card card-accent"><strong>Social:</strong> ${esc(wr.social.verdict)} (${wr.social.confirmedPlansCount} confirmed)</div>
        </div>
        <p style="margin-top:10px;"><strong>Next Decision:</strong> ${esc(wr.overall.nextDecision)}</p>
      </div>

      ${
        state.simState === 'retry_wait'
          ? '<div class="toast warn" style="margin-bottom:12px;">Worker status: <strong>retry_wait</strong> (transient Gemini failure; next retry in 2s). Deterministic briefing above remains available.</div>'
          : state.simState === 'stale'
            ? '<div class="toast risk" style="margin-bottom:12px;">Proposal stale (<code>409 Conflict</code>): plan facts changed while run was pending. Re-preview before approving.</div>'
            : ''
      }

      <div class="grid">
        <div class="card">
          <span class="badge ok">Already Free Example</span>
          <h3 style="margin-top:8px;">"Can I keep Thursday 2026-12-10 free?"</h3>
          <p>${esc(haf.run.validatedOutput.summary)}</p>
          <p class="meta">Scheduler facts: <code>alreadyFree: true</code> · Proposals created: 0</p>
        </div>

        <div class="card">
          <span class="badge warn">Move Needed · Fake-Adapter Prose</span>
          <h3 style="margin-top:8px;">"Can I keep Friday free?"</h3>
          <p>${esc(hf.run.validatedOutput.summary)}</p>
          ${hf.proposals[0].options
            .map(
              (o) => `
              <div class="agenda-item">
                <strong>${esc(o.label)}</strong>
                <p class="meta">Buffer consumed: ${o.bufferDaysConsumed}d · Remaining: ${o.remainingBufferDays}d</p>
              </div>
            `,
            )
            .join('')}
          <button class="btn btn-primary" id="btn-hagen-approve" style="margin-top:10px;" ${state.hagenFridayApproved ? 'disabled' : ''}>
            ${state.hagenFridayApproved ? 'Approved on Calendar' : 'Approve "Keep Friday Free"'}
          </button>
        </div>
      </div>

      <details class="card" style="margin-top:16px;">
        <summary>Protected Target at Risk Example (Scheduler Fact)</summary>
        <p class="meta">${esc(risk.conflicts[0].message)}</p>
      </details>
    `;
  }

  function render() {
    renderToolbar();
    const app = document.getElementById('app');
    app.className = `viewport-frame ${state.viewport}`;
    let body = '';
    if (state.screen === 'login') body = renderLogin();
    else if (state.screen === 'home') body = renderHome();
    else if (state.screen === 'ce') body = renderCe();
    else if (state.screen === 'calendar') body = renderCalendar();
    else if (state.screen === 'placement') body = renderPlacement();
    else if (state.screen === 'social') body = renderSocial();
    else if (state.screen === 'hagen') body = renderHagen();

    app.innerHTML =
      renderNav() +
      (state.lastMessage ? `<div class="toast" style="margin-bottom:12px;">${esc(state.lastMessage)}</div>` : '') +
      body;

    app.querySelectorAll('[data-screen]').forEach((btn) => {
      btn.onclick = () => {
        state.screen = btn.getAttribute('data-screen');
        state.lastMessage = '';
        render();
      };
    });
    app.querySelectorAll('[data-goto]').forEach((btn) => {
      btn.onclick = () => {
        state.screen = btn.getAttribute('data-goto');
        state.lastMessage = '';
        render();
      };
    });

    const signin = document.getElementById('btn-signin');
    if (signin) signin.onclick = () => { state.screen = 'home'; state.lastMessage = 'Signed in (session cookie set).'; render(); };

    const ceBurst = document.getElementById('btn-ce-burst');
    if (ceBurst) ceBurst.onclick = () => { if (state.ceGeo4WorkbookDone < 25) state.ceGeo4WorkbookDone++; state.lastMessage = `Logged burst -> ${state.ceGeo4WorkbookDone}/25`; render(); };

    const ceCorr = document.getElementById('btn-ce-correct');
    if (ceCorr) ceCorr.onclick = () => { if (state.ceGeo4WorkbookDone > 0) state.ceGeo4WorkbookDone--; state.lastMessage = `Corrected session -> ${state.ceGeo4WorkbookDone}/25`; render(); };

    const appRev = document.getElementById('btn-approve-rev');
    if (appRev) appRev.onclick = () => { state.ceGeo5RevisionStatus = 'approved'; state.lastMessage = 'Revision approved -> visible on Calendar (2026-12-18).'; render(); };

    const compRev = document.getElementById('btn-complete-rev');
    if (compRev) compRev.onclick = () => { state.ceGeo5RevisionStatus = 'completed'; state.lastMessage = 'Revision completed -> First Revision readiness updated.'; render(); };

    const calAll = document.getElementById('cal-all');
    if (calAll) calAll.onclick = () => { state.calendarWorkspace = 'all'; render(); };

    const calCe = document.getElementById('cal-ce');
    if (calCe) calCe.onclick = () => { state.calendarWorkspace = 'ce'; render(); };

    const dsaBurst = document.getElementById('btn-dsa-burst');
    if (dsaBurst) dsaBurst.onclick = () => { state.dsaUniqueSolved++; state.lastMessage = `Logged DSA solve -> ${state.dsaUniqueSolved}/50`; render(); };

    const socSave = document.getElementById('btn-soc-save');
    if (socSave) socSave.onclick = () => { state.rheaDueCount = Math.max(0, state.rheaDueCount - 1); state.lastMessage = 'Saved journal + closed promise + confirmed plan in 1 transaction.'; render(); };

    const hagenApp = document.getElementById('btn-hagen-approve');
    if (hagenApp) hagenApp.onclick = () => { state.hagenFridayApproved = true; state.lastMessage = 'Approved keeping Friday (2026-12-11) free. Calendar updated.'; render(); };
  }

  render();
})();
