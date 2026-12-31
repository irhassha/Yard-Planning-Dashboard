// replan.js
// Logic for Replan Analyzer (Smart Slot Finder) integrated into Yard Planning Dashboard

let selectedFullSlotsHistory = [];
let currentReplanMatches = [];
let currentReplanUnit = "";
let activeReplanBlockFilter = 'ALL';
let replanPriorityMode = 'NORMAL';
let isAnalysisModalOpen = false;
let maxReplanTier = 5;

// --- MULTI-CONTAINER STATE ---
let parsedHeadersReplan = [];
let parsedContainersReplan = [];  // Array of {values, parsed, display}
let selectedContainerIdxReplan = 0;

// --- CLASH ANALYSIS ---
/**
 * Analyze potential clashes for a given slot.
 * A clash occurs when another vessel has containers in the same block,
 * within 5 slots distance, AND has overlapping ETA-ETD schedule.
 *
 * @param {string} blockId - Block name (e.g. 'C03')
 * @param {number} slotNum - Slot number of the recommended slot
 * @param {string} targetCarrier - Carrier name of the container being replanned
 * @param {string} targetService - Service name of the container being replanned
 * @returns {Array} Array of clash objects: { vessel, distance, eta, etd }
 */
function analyzeSlotClash(blockId, slotNum, targetCarrier, targetService) {
    const schedule = window.scheduleData || [];
    const db = window.invData || [];
    if (!schedule.length || !db.length || !targetCarrier) return [];

    // 1. Find the schedule entry for the TARGET carrier
    const normTarget = targetCarrier.toUpperCase().trim();
    const targetSchedule = schedule.find(s => {
        const sv = s.carrier.toUpperCase().trim();
        return sv === normTarget || sv.includes(normTarget) || normTarget.includes(sv);
    });
    if (!targetSchedule) return []; // No schedule found for target carrier

    // 2. Find all OTHER carriers in the same block (excluding target carrier)
    let otherCarriersInBlock = {}; // carrier => { slots: Set, minSlot, maxSlot }
    db.forEach(item => {
        if ((item.block || '').toUpperCase() !== blockId.toUpperCase()) return;
        const itemCarrier = (item.carrier || '').toUpperCase().trim();
        if (!itemCarrier || itemCarrier === normTarget) return;
        // Also skip if same service+carrier combo
        const itemService = (item.service || '').toUpperCase().trim();
        if (itemCarrier === normTarget) return;

        const itemSlot = parseInt(item.slot);
        if (isNaN(itemSlot) || itemSlot <= 0) return;

        if (!otherCarriersInBlock[itemCarrier]) {
            otherCarriersInBlock[itemCarrier] = { slots: new Set(), service: itemService };
        }
        otherCarriersInBlock[itemCarrier].slots.add(itemSlot);
    });

    // 3. For each other carrier, check schedule overlap AND slot distance
    const clashes = [];
    const SLOT_GAP_THRESHOLD = 5;

    for (const [otherCarrier, data] of Object.entries(otherCarriersInBlock)) {
        // Find schedule for this other carrier
        const otherSchedule = schedule.find(s => {
            const sv = s.carrier.toUpperCase().trim();
            return sv === otherCarrier || sv.includes(otherCarrier) || otherCarrier.includes(sv);
        });
        if (!otherSchedule) continue;

        // Check ETA-ETD overlap
        const overlap = targetSchedule.eta < otherSchedule.etd && targetSchedule.etd > otherSchedule.eta;
        if (!overlap) continue;

        // Calculate minimum slot distance from recommended slot to any of this carrier's slots
        let minDist = Infinity;
        let closestSlot = null;
        data.slots.forEach(s => {
            const dist = Math.abs(slotNum - s);
            if (dist < minDist) {
                minDist = dist;
                closestSlot = s;
            }
        });

        if (minDist <= SLOT_GAP_THRESHOLD) {
            // Format dates for display
            const fmtDate = (d) => {
                if (!d) return '?';
                return `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}`;
            };
            const fmtDateTime = (d) => {
                if (!d) return '?';
                return `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
            };
            clashes.push({
                vessel: otherCarrier,
                distance: minDist,
                closestSlot: closestSlot,
                eta: fmtDateTime(otherSchedule.eta),
                etd: fmtDateTime(otherSchedule.etd),
                etaShort: fmtDate(otherSchedule.eta),
                etdShort: fmtDate(otherSchedule.etd),
                containerCount: data.slots.size
            });
        }
    }

    // Sort by distance (closest first)
    clashes.sort((a, b) => a.distance - b.distance);
    return clashes;
}

function setReplanMaxTier(tier) {
    maxReplanTier = tier;
    const btn5 = document.getElementById('btn-tier-5');
    const btn6 = document.getElementById('btn-tier-6');
    const activeClass = 'px-3 py-1 rounded-md text-xs font-bold bg-white shadow-sm text-emerald-700';
    const inactiveClass = 'px-3 py-1 rounded-md text-xs font-bold text-slate-500 hover:text-slate-700';

    if (tier === 5) {
        if (btn5) btn5.className = activeClass;
        if (btn6) btn6.className = inactiveClass;
    } else {
        if (btn5) btn5.className = inactiveClass;
        if (btn6) btn6.className = activeClass;
    }

    if (currentReplanMatches.length > 0) {
        calculateAvailableSlotsReplan();
    }
}

function openAnalysisModal() {
    const modal = document.getElementById('analysisModal');
    if (!modal || isAnalysisModalOpen) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');
    isAnalysisModalOpen = true;
}

function closeAnalysisModal() {
    const modal = document.getElementById('analysisModal');
    if (!modal || !isAnalysisModalOpen) return;
    modal.classList.add('hidden');
    modal.classList.remove('flex');
    isAnalysisModalOpen = false;
}

function normalizeReplan(str) {
    if (str === undefined || str === null) return "";
    return str.toString()
        .replace(/_x000D_/g, '')
        .replace(/[\r\n\t]/g, ' ')
        .replace(/,/g, '.')
        .replace(/\s*-\s*/g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
}

function cleanReplanKey(str) {
    return normalizeReplan(str).replace(/[^a-z0-9]/g, '');
}

// 'EMPTY', 'FULL', or '' when the status is not given
function loadStatusReplan(value) {
    const status = normalizeReplan(value).toUpperCase();
    if (!status) return '';
    return (status.includes('EMPTY') || ['E', 'MT', 'MTY'].includes(status)) ? 'EMPTY' : 'FULL';
}

// Load status of a unit in the Unit List, for pasted data without a load status column
function findUnitLoadStatusReplan(unit) {
    const key = cleanReplanKey(unit);
    const item = key ? (window.invData || []).find(it => cleanReplanKey(it.unit) === key) : null;
    return item ? loadStatusReplan(item.loadStatus) : '';
}

function updatePriorityButtonsReplan() {
    const styles = {
        NORMAL: { active: 'bg-emerald-50 text-emerald-700 border-emerald-300', inactive: 'bg-white text-slate-500 border-slate-200' },
        MIX_WC: { active: 'bg-red-50 text-red-700 border-red-300', inactive: 'bg-white text-slate-500 border-slate-200' },
        MIX_SPOD_WC: { active: 'bg-red-100 text-red-800 border-red-400', inactive: 'bg-white text-slate-500 border-slate-200' }
    };

    const modes = ['NORMAL', 'MIX_WC', 'MIX_SPOD_WC'];
    modes.forEach(mode => {
        const btn = document.getElementById(`priority-${mode}`);
        if (!btn) return;
        const style = styles[mode] || styles.NORMAL;
        btn.className = `px-3 py-1.5 text-xs font-bold rounded-lg border transition-all ${replanPriorityMode === mode ? style.active : style.inactive}`;
    });

    const statusText = { 'NORMAL': 'Normal', 'MIX_WC': 'MIX WC', 'MIX_SPOD_WC': 'MIX SPOD & WC' };
    const statusEl = document.getElementById('replanPriorityStatus');
    if (statusEl) {
        statusEl.innerHTML = `Mode aktif: <span class="font-semibold text-emerald-600">${statusText[replanPriorityMode] || 'Normal'}</span>`;
    }
}

function setReplanPriority(mode) {
    if (replanPriorityMode === mode) return;
    replanPriorityMode = mode;
    updatePriorityButtonsReplan();
    // Re-analyze the currently selected container without re-parsing
    if (parsedContainersReplan.length > 0 && (window.invData || []).length) {
        selectContainerReplan(selectedContainerIdxReplan);
    }
}

function analyzeReplan() {
    const text = document.getElementById('rawInput').value.trim();
    const db = window.invData || [];
    
    if (!text || db.length === 0) {
        renderEmptyStateReplan();
        if(db.length === 0 && text) alert("Please upload Unit List first.");
        return;
    }

    openAnalysisModal();

    const lines = text.split(/\r?\n/).filter(l => l.trim());
    parsedHeadersReplan = lines[0].split('\t').map(h => h.trim());

    // Parse ALL data rows (line 1..N)
    parsedContainersReplan = [];
    const targetKeys = ['Unit', 'Service Out', 'Carrier Out', 'SPOD', 'Unit length', 'Wt. cl.', 'Cont. type', 'Unit height', 'Load status'];

    for (let i = 1; i < lines.length; i++) {
        const vals = lines[i].split('\t').map(v => v.trim());
        if (vals.length <= 1) continue;

        const findVal = (name) => {
            const cName = cleanReplanKey(name);
            const idx = parsedHeadersReplan.findIndex(h => cleanReplanKey(h) === cName);
            return idx !== -1 ? normalizeReplan(vals[idx]) : "";
        };
        const getRawVal = (name) => {
            const idx = parsedHeadersReplan.indexOf(name);
            return idx !== -1 ? vals[idx] : "-";
        };

        const loadStatus = loadStatusReplan(findVal('Load status')) || findUnitLoadStatusReplan(findVal('Unit'));

        parsedContainersReplan.push({
            values: vals,
            parsed: {
                unit: findVal('Unit').toUpperCase(),
                svc: findVal('Service Out'),
                carr: findVal('Carrier Out'),
                spod: findVal('SPOD'),
                len: findVal('Unit length'),
                wt: findVal('Wt. cl.'),
                type: findVal('Cont. type'),
                height: findVal('Unit height'),
                loadStatus,
            },
            display: {
                ...targetKeys.reduce((o, k) => { o[k] = getRawVal(k); return o; }, {}),
                'Load status': loadStatus || 'Unknown'
            }
        });
    }

    if (parsedContainersReplan.length === 0) {
        renderEmptyStateReplan();
        return;
    }

    // Render comparison table
    renderComparisonTableReplan();

    // Auto-select first container
    selectedContainerIdxReplan = 0;
    selectContainerReplan(0);
}

function renderComparisonTableReplan() {
    const targetKeys = ['Unit', 'Service Out', 'Carrier Out', 'SPOD', 'Unit length', 'Wt. cl.', 'Cont. type', 'Unit height', 'Load status'];
    const container = document.getElementById('replanPreviewContainer');
    if (!container) return;

    // Build a badge showing how many containers were parsed
    const countBadge = `<span class="text-xs font-bold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200">${parsedContainersReplan.length} container${parsedContainersReplan.length > 1 ? 's' : ''}</span>`;

    // Update header badge
    const badgeEl = document.getElementById('replanComparisonBadge');
    if (badgeEl) badgeEl.innerHTML = countBadge;

    let tableHtml = `
        <div class="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table class="w-full text-left text-xs">
                <thead class="bg-slate-50 sticky top-0 z-10">
                    <tr>
                        <th class="px-3 py-2.5 font-semibold text-slate-500 w-8 text-center">#</th>
                        ${targetKeys.map(k => `<th class="px-3 py-2.5 font-semibold text-slate-500 whitespace-nowrap">${k}</th>`).join('')}
                    </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">
                    ${parsedContainersReplan.map((c, idx) => `
                        <tr id="replan-container-row-${idx}" class="replan-container-row cursor-pointer transition-all hover:bg-emerald-50/50 ${idx === selectedContainerIdxReplan ? 'bg-emerald-50 border-l-[3px] border-l-emerald-500' : ''}" onclick="selectContainerReplan(${idx})">
                            <td class="px-3 py-2.5 text-center">
                                <div class="w-4 h-4 rounded-full border-2 ${idx === selectedContainerIdxReplan ? 'border-emerald-500' : 'border-slate-300'} flex items-center justify-center mx-auto">
                                    ${idx === selectedContainerIdxReplan ? '<div class="w-2 h-2 rounded-full bg-emerald-500"></div>' : ''}
                                </div>
                            </td>
                            ${targetKeys.map(k => {
                                const val = c.display[k] || '-';
                                const isUnit = k === 'Unit';
                                if (k === 'Load status' && val === 'Unknown') {
                                    return `<td class="px-3 py-2.5 whitespace-nowrap font-bold text-red-600" title="Not in the pasted data or the Unit List, so empty and full are not separated">Unknown</td>`;
                                }
                                return `<td class="px-3 py-2.5 font-mono whitespace-nowrap ${isUnit ? 'font-bold text-slate-800' : 'text-slate-600'}">${val}</td>`;
                            }).join('')}
                        </tr>
                    `).join('')}
                </tbody>
            </table>
        </div>
    `;

    container.innerHTML = tableHtml;
}

function selectContainerReplan(idx) {
    if (idx < 0 || idx >= parsedContainersReplan.length) return;
    selectedContainerIdxReplan = idx;
    const db = window.invData || [];

    // Re-render comparison table to update row highlighting
    renderComparisonTableReplan();

    const selected = parsedContainersReplan[idx];
    const target = selected.parsed;

    currentReplanUnit = target.unit;
    window.currentReplanTarget = target;

    // Update Recommended Slots header with active unit
    const slotHeader = document.getElementById('replanSlotHeaderUnit');
    if (slotHeader) {
        slotHeader.innerHTML = `Recommended Slots <span class="text-emerald-600">— ${currentReplanUnit || 'N/A'}</span>`;
    }

    // Run matching logic
    currentReplanMatches = db.filter(item => {
        // Required in every mode: never mix empty and full (skipped only when the status is unknown)
        if (target.loadStatus && loadStatusReplan(item.loadStatus) !== target.loadStatus) return false;

        const matchSvc = normalizeReplan(item.service) === target.svc;
        const matchCarr = normalizeReplan(item.carrier) === target.carr;
        const matchLen = normalizeReplan(item.length) === target.len;
        const matchType = normalizeReplan(item.conttype) === target.type;
        const matchHeight = normalizeReplan(item.unitheight) === target.height;

        const p1 = parseInt(item.wtcl);
        const p2 = parseInt(target.wt);
        const matchWt = (normalizeReplan(item.wtcl) === target.wt) || (!isNaN(p1) && !isNaN(p2) && p1 === p2);
        const matchSpod = normalizeReplan(item.spod) === target.spod;

        if (replanPriorityMode === 'MIX_SPOD_WC') {
            return matchSvc && matchCarr && matchLen && matchType && matchHeight;
        }
        if (replanPriorityMode === 'MIX_WC') {
            return matchSvc && matchCarr && matchSpod && matchLen && matchType && matchHeight;
        }
        return matchSvc && matchCarr && matchSpod && matchLen && matchType && matchHeight && matchWt;
    });

    calculateAvailableSlotsReplan();
}

function calculateAvailableSlotsReplan() {
    const out = document.getElementById('replanSlotDisplay');
    const filterContainer = document.getElementById('replanFilterContainer');
    const db = window.invData || [];

    const hideGreyOutForCluster = document.getElementById('toggleGreyOutBlocks')?.checked !== false;
    const tgt = window.currentReplanTarget || {};
    let tgtGreyOutBlocks = [];
    if (window.activeGreyOutBlocksMap && tgt && tgt.carr) {
        const targetSearch = `${tgt.carr}||${tgt.svc}`;
        for (const [key, blocks] of Object.entries(window.activeGreyOutBlocksMap)) {
            const parts = key.split('||');
            const normKey = `${normalizeReplan(parts[0])}||${normalizeReplan(parts[1] || '')}`;
            if (normKey === targetSearch) {
                tgtGreyOutBlocks = blocks;
                break;
            }
        }
    }

    let activeClusterBlocks = [];
    let clusterBlockCounts = {}; // block => unit count
    if (tgt && tgt.carr && window.invData) {
        let vesselBlockMap = {}; // block => count
        (window.invData || []).forEach(it => {
            if (!it.move.includes('export')) return;
            if (normalizeReplan(it.carrier) === tgt.carr &&
                normalizeReplan(it.service) === tgt.svc) {
                const blk = (it.block || '').toUpperCase();
                if (blk) vesselBlockMap[blk] = (vesselBlockMap[blk] || 0) + 1;
            }
        });
        activeClusterBlocks = Object.keys(vesselBlockMap).filter(b => b && !['C01', 'C02', 'D01', 'BR9', 'RC9', 'OOG', 'N'].includes(b) && !b.startsWith('E') && (!hideGreyOutForCluster || !tgtGreyOutBlocks.includes(b))).sort();
        clusterBlockCounts = vesselBlockMap;
    }

    let clusterHtml = "";
    if (activeClusterBlocks.length > 0) {
        const totalUnits = activeClusterBlocks.reduce((sum, b) => sum + (clusterBlockCounts[b] || 0), 0);
        const getCountStyle = (count) => {
            if (count > 200) return 'bg-red-600 text-white border-red-700';
            if (count > 100) return 'bg-amber-400 text-slate-900 border-amber-500';
            return 'bg-blue-100 text-blue-700 border-blue-200';
        };
        const getTotalStyle = (count) => {
            if (count > 200) return 'bg-red-600 text-white border-red-700';
            if (count > 100) return 'bg-amber-400 text-slate-900 border-amber-500';
            return 'bg-blue-100 text-blue-700 border-blue-200';
        };
        clusterHtml = `
            <div class="mb-4 p-3 bg-blue-50/50 border border-blue-100 rounded-xl flex flex-col sm:flex-row sm:items-center justify-between shadow-sm gap-2">
                <div class="flex items-center gap-2">
                    <span class="material-symbols-outlined text-blue-500 text-[18px]">group_work</span>
                    <span class="text-[11px] font-bold text-slate-700 uppercase tracking-wide">Active Cluster <span class="text-blue-600">(${(tgt.carr || 'N/A').toUpperCase()} - ${(tgt.svc || 'N/A').toUpperCase()})</span>:</span>
                    <span class="text-[10px] font-bold px-1.5 py-0.5 rounded border ${getTotalStyle(totalUnits)}">${totalUnits} units</span>
                </div>
                <div class="flex flex-wrap gap-1">
                    ${activeClusterBlocks.map(b => { const cnt = clusterBlockCounts[b] || 0; const style = getCountStyle(cnt); return `<span class="px-2 py-0.5 text-[10px] font-black rounded shadow-sm border ${style}">${b} (${cnt})</span>`; }).join('')}
                </div>
            </div>
        `;
    } else if (tgt && tgt.carr) {
        clusterHtml = `
            <div class="mb-4 p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between shadow-sm">
                <div class="flex items-center gap-2">
                    <span class="material-symbols-outlined text-slate-400 text-[18px]">group_work</span>
                    <span class="text-[11px] font-bold text-slate-500 uppercase tracking-wide">Active Cluster:</span>
                </div>
                <div class="text-[10px] font-bold text-slate-400">No active cluster found</div>
            </div>
        `;
    }

    if (currentReplanMatches.length === 0) {
        out.innerHTML = `
            ${clusterHtml}
            <div class="p-6 bg-red-50 border border-red-200 rounded-xl text-center">
                <span class="material-symbols-outlined text-red-500 text-3xl mb-2">error</span>
                <p class="text-red-700 font-bold">No matching stacks found in Unit List.</p>
                <p class="text-xs text-red-500 mt-1">Check Service, Carrier, SPOD, Dimensions, Weight Class, and Load Status.</p>
            </div>`;
        filterContainer.classList.add('hidden');
        return;
    }

    let stackInfo = {};
    currentReplanMatches.forEach(m => {
        let fullSlotRaw = (m._raw_slot || "").trim();
        if (fullSlotRaw.includes('-')) {
            let p = fullSlotRaw.split('-');
            let tier = parseInt(p.pop());
            let base = p.join('-');
            if (!isNaN(tier)) {
                if (!stackInfo[base]) stackInfo[base] = 0;
                if (tier > stackInfo[base]) stackInfo[base] = tier;
            }
        }
    });

    let allStackInfo = {};
    db.forEach(m => {
        let fullSlotRaw = (m._raw_slot || "").trim();
        if (fullSlotRaw.includes('-')) {
            let p = fullSlotRaw.split('-');
            let tier = parseInt(p.pop());
            let base = p.join('-');
            if (!isNaN(tier)) {
                if (!allStackInfo[base]) allStackInfo[base] = new Set();
                allStackInfo[base].add(tier);
            }
        }
    });

    // --- EMPTY ROW DETECTION ---
    // Collect all unique BLOCK-SLOT (without row) from matching containers
    // and determine existing row ranges per BLOCK-SLOT from ALL inventory data
    let matchingSlots = new Set(); // Set of "BLOCK-SLOTNUM" strings
    currentReplanMatches.forEach(m => {
        let fullSlotRaw = (m._raw_slot || "").trim();
        if (fullSlotRaw.includes('-')) {
            let p = fullSlotRaw.split('-');
            if (p.length >= 3) {
                let blockSlot = p[0] + '-' + p[1]; // e.g. "C03-12"
                matchingSlots.add(blockSlot);
            }
        }
    });

    // Build a map of BLOCK-SLOT => Set of occupied rows (from ALL containers)
    let slotRowMap = {}; // "BLOCK-SLOTNUM" => Set of row numbers that have at least tier 1
    let slotMaxRow = {}; // "BLOCK-SLOTNUM" => max row number observed
    db.forEach(m => {
        let fullSlotRaw = (m._raw_slot || "").trim();
        if (fullSlotRaw.includes('-')) {
            let p = fullSlotRaw.split('-');
            if (p.length >= 4) {
                let blockSlot = p[0] + '-' + p[1];
                let rowNum = parseInt(p[2]);
                if (!isNaN(rowNum) && rowNum > 0) {
                    if (!slotRowMap[blockSlot]) slotRowMap[blockSlot] = new Set();
                    slotRowMap[blockSlot].add(rowNum);
                    if (!slotMaxRow[blockSlot] || rowNum > slotMaxRow[blockSlot]) {
                        slotMaxRow[blockSlot] = rowNum;
                    }
                }
            }
        }
    });

    let stacks = [];
    const usedFullSlots = new Set(selectedFullSlotsHistory.map(h => h.fullSlot.trim()));

    const hideGreyOut = document.getElementById('toggleGreyOutBlocks')?.checked !== false; // Default true (hidden) if element not found
    const greyOutBlocks = tgtGreyOutBlocks;

    Object.keys(stackInfo).forEach(base => {
        let parts = base.split('-');
        let blockId = parts.length > 0 ? parts[0] : "Other";

        // Filter out greyed blocks from Cluster Spreading if the toggle is ON
        if (hideGreyOut && greyOutBlocks.includes(blockId)) return;

        let matchingMaxOccupied = stackInfo[base];
        let occupiedTiers = allStackInfo[base] ? Array.from(allStackInfo[base]) : [];
        let maxOccupied = occupiedTiers.length > 0 ? Math.max(...occupiedTiers) : matchingMaxOccupied;

        // 1. RULE: Do not recommend slot if there is an unmatching container on top!
        if (maxOccupied > matchingMaxOccupied) return;

        // 2. RULE: Do not stack on top of an IMDG container!
        const topMostItem = currentReplanMatches.find(m => (m._raw_slot || "").trim() === `${base}-${matchingMaxOccupied}`);
        if (topMostItem) {
            const moveTxt = (topMostItem.move || "").toLowerCase();
            const contType = (topMostItem.conttype || "").toLowerCase();
            const blockName = (topMostItem.block || "").toUpperCase();
            
            if (moveTxt.includes("imdg") || moveTxt.includes("dg") || 
                contType.includes("imdg") || contType.includes("dg") || 
                ['C01', 'C02', 'D01'].includes(blockName)) {
                return; // SKIP: Cannot stack on top of IMDG
            }
        }

        let availableTiers = [];

        for (let t = maxOccupied + 1; t <= maxReplanTier; t++) {
            let potentialSlot = `${base}-${t}`;
            if (!usedFullSlots.has(potentialSlot)) {
                availableTiers.push({ tier: t, raw: potentialSlot });
            }
        }

        if (availableTiers.length > 0) {
            stacks.push({ base: base, block: blockId, tiers: availableTiers, occupied: maxOccupied, isEmpty: false });
        }
    });

    // --- ADD EMPTY ROW RECOMMENDATIONS ---
    // For each matching BLOCK-SLOT, find rows that are completely empty (no container at all)
    matchingSlots.forEach(blockSlot => {
        let parts = blockSlot.split('-');
        let blockId = parts[0];

        // Filter out greyed blocks
        if (hideGreyOut && greyOutBlocks.includes(blockId)) return;

        // Skip special blocks
        if (['C01', 'C02', 'D01'].includes(blockId)) return;

        let occupiedRows = slotRowMap[blockSlot] || new Set();
        let maxRowInSlot = slotMaxRow[blockSlot] || 6; // default to 6 rows if unknown
        // Ensure we check at least up to 6 rows (standard yard layout)
        maxRowInSlot = Math.max(maxRowInSlot, 6);

        for (let row = 1; row <= maxRowInSlot; row++) {
            if (occupiedRows.has(row)) continue; // Row has containers, skip

            let paddedRow = String(row).padStart(2, '0');
            let base = `${blockSlot}-${paddedRow}`;

            // Check this base isn't already in stacks (shouldn't be, since it's empty)
            if (stacks.some(s => s.base === base)) continue;

            // Also check if allStackInfo has any tier for this base (handles un-padded row numbers)
            let baseAlt = `${blockSlot}-${row}`;
            if (allStackInfo[base] || allStackInfo[baseAlt]) continue;

            let availableTiers = [];
            for (let t = 1; t <= maxReplanTier; t++) {
                let potentialSlot = `${base}-${t}`;
                if (!usedFullSlots.has(potentialSlot)) {
                    availableTiers.push({ tier: t, raw: potentialSlot });
                }
            }

            if (availableTiers.length > 0) {
                stacks.push({ base: base, block: blockId, tiers: availableTiers, occupied: 0, isEmpty: true });
            }
        }
    });

    // --- CLASH ANALYSIS ---
    // Analyze potential clashes for each recommended stack
    const targetCarrierForClash = (tgt.carr || '').toUpperCase().trim();
    const targetServiceForClash = (tgt.svc || '').toUpperCase().trim();
    stacks.forEach(stack => {
        const parts = stack.base.split('-');
        const slotNum = parts.length >= 2 ? parseInt(parts[1]) : 0;
        stack.clashInfo = analyzeSlotClash(stack.block, slotNum, targetCarrierForClash, targetServiceForClash);
    });

    if (stacks.length === 0) {
        out.innerHTML = `
            ${clusterHtml}
            <div class="p-6 bg-yellow-50 border border-yellow-200 rounded-xl text-center">
                <span class="material-symbols-outlined text-yellow-500 text-3xl mb-2">layers_clear</span>
                <p class="text-yellow-700 font-bold">All stackable tiers (up to ${maxReplanTier}) are full or selected based on current match criteria.</p>
            </div>`;
        filterContainer.classList.add('hidden');
        return;
    }

    const blocks = [...new Set(stacks.map(s => s.block))].sort();

    if (blocks.length > 0) {
        let filterHtml = `<button onclick="setFilterReplan('ALL')" class="px-3 py-1.5 text-xs font-bold rounded-lg border transition-all ${activeReplanBlockFilter === 'ALL' ? 'bg-blue-500 text-white border-blue-500 shadow-sm' : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'}">ALL</button>`;
        blocks.forEach(b => {
            filterHtml += `<button onclick="setFilterReplan('${b}')" class="px-3 py-1.5 text-xs font-bold rounded-lg border transition-all ${activeReplanBlockFilter === b ? 'bg-blue-500 text-white border-blue-500 shadow-sm' : 'bg-white text-slate-500 border-slate-200 hover:bg-slate-50'}">${b}</button>`;
        });
        filterContainer.innerHTML = filterHtml;
        filterContainer.classList.remove('hidden');
    }

    const displayBlocks = activeReplanBlockFilter === 'ALL' ? blocks : blocks.filter(b => b === activeReplanBlockFilter);
    let html = "";

    displayBlocks.forEach(blockName => {
        const blockStacks = stacks.filter(s => s.block === blockName).sort((a,b) => {
            // Sort: non-empty first, then empty rows, then alphabetical within each group
            if (a.isEmpty !== b.isEmpty) return a.isEmpty ? 1 : -1;
            return a.base.localeCompare(b.base);
        });
        if (blockStacks.length === 0) return;

        const emptyCount = blockStacks.filter(s => s.isEmpty).length;
        const normalCount = blockStacks.length - emptyCount;

        html += `
            <div class="animate-fade-in relative">
                <div class="flex items-center gap-2 mb-3 mt-4 border-b border-slate-100 pb-2">
                    <span class="h-2.5 w-2.5 rounded-full bg-blue-500"></span>
                    <h3 class="text-sm font-black text-slate-700 uppercase tracking-widest">Block ${blockName}</h3>
                    <span class="text-[10px] uppercase font-bold bg-slate-100 text-slate-500 px-2 py-0.5 rounded-full border border-slate-200 ml-2">${normalCount} Stacks</span>
                    ${emptyCount > 0 ? `<span class="text-[10px] uppercase font-bold bg-emerald-50 text-emerald-600 px-2 py-0.5 rounded-full border border-emerald-200">${emptyCount} Empty Row${emptyCount > 1 ? 's' : ''}</span>` : ''}
                </div>
                <div class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
                    ${blockStacks.map(stack => {
                        const hasClash = stack.clashInfo && stack.clashInfo.length > 0;
                        const clashDetailHtml = hasClash ? `
                            <div class="z-10 mt-1 space-y-1">
                                ${stack.clashInfo.map(c => `
                                    <div class="bg-red-50 border border-red-200 rounded-lg px-2 py-1.5 text-[9px] leading-tight">
                                        <div class="flex items-center gap-1 mb-0.5">
                                            <span class="material-symbols-outlined text-red-500 text-[12px]">directions_boat</span>
                                            <span class="font-black text-red-800 truncate" title="${c.vessel}">${c.vessel}</span>
                                            <span class="text-red-600 font-bold ml-auto whitespace-nowrap">${c.distance} slot${c.distance !== 1 ? 's' : ''}</span>
                                        </div>
                                        <div class="text-red-600 font-mono pl-4">${c.etaShort} → ${c.etdShort} <span class="text-red-400">(${c.containerCount} units)</span></div>
                                    </div>
                                `).join('')}
                            </div>` : '';

                        if (stack.isEmpty) {
                            // Empty row card - green accent, or red if clash
                            const borderClass = hasClash ? 'border-red-300 bg-red-50/25' : 'border-emerald-200 bg-emerald-50/40';
                            return `
                        <div class="${borderClass} rounded-xl p-3 flex flex-col gap-2 relative overflow-hidden group hover:shadow-md transition-shadow">
                            <div class="absolute top-0 right-0 p-1 opacity-5 group-hover:opacity-10 transition-opacity"><span class="material-symbols-outlined text-4xl ${hasClash ? 'text-red-400' : 'text-emerald-400'}">add_circle</span></div>
                            <div class="flex justify-between items-start z-10">
                                <span class="text-xs font-black text-slate-700 tracking-tight font-mono">${stack.base}</span>
                                <div class="flex flex-col items-end gap-0.5">
                                    <span class="text-[9px] text-emerald-700 font-bold bg-emerald-100 border border-emerald-200 px-1.5 py-0.5 rounded">EMPTY ROW</span>
                                    ${hasClash ? '<span class="flex items-center gap-0.5 text-[9px] font-black text-red-700 bg-red-100 border border-red-300 px-1.5 py-0.5 rounded shadow-sm"><span class="material-symbols-outlined text-[11px] text-red-600 font-bold">warning</span>CLASH</span>' : ''}
                                </div>
                            </div>
                            ${clashDetailHtml}
                            <div class="flex flex-wrap gap-1.5 z-10 mt-2">
                                ${stack.tiers.map(t => `<button onclick="selectSlotReplan('${t.raw}')" class="flex-1 min-w-[32px] py-1 flex items-center justify-center bg-emerald-50 hover:bg-emerald-500 text-emerald-600 hover:text-white border border-emerald-200 hover:border-emerald-500 text-[10px] font-black rounded transition-all active:scale-95">T${t.tier}</button>`).join('')}
                            </div>
                        </div>`;
                        } else {
                            // Normal stack card - blue accent, or red border if clash
                            const borderClass = hasClash ? 'border-red-300 bg-red-50/15' : 'border-slate-200 bg-white';
                            const iconClass = hasClash ? 'text-red-300' : '';
                            return `
                        <div class="${borderClass} rounded-xl p-3 flex flex-col gap-2 relative overflow-hidden group hover:shadow-md transition-shadow">
                            <div class="absolute top-0 right-0 p-1 opacity-5 group-hover:opacity-10 transition-opacity"><span class="material-symbols-outlined text-4xl ${iconClass}">inventory_2</span></div>
                            <div class="flex justify-between items-start z-10">
                                <span class="text-xs font-black text-slate-700 tracking-tight font-mono">${stack.base}</span>
                                <div class="flex flex-col items-end gap-0.5">
                                    <span class="text-[10px] text-slate-500 font-bold bg-slate-50 border border-slate-100 px-1.5 py-0.5 rounded">Top: <span class="text-slate-800">${stack.occupied}</span></span>
                                    ${hasClash ? '<span class="flex items-center gap-0.5 text-[9px] font-black text-red-700 bg-red-100 border border-red-300 px-1.5 py-0.5 rounded shadow-sm"><span class="material-symbols-outlined text-[11px] text-red-600 font-bold">warning</span>CLASH</span>' : ''}
                                </div>
                            </div>
                            ${clashDetailHtml}
                            <div class="flex flex-wrap gap-1.5 z-10 mt-2">
                                ${stack.tiers.map(t => `<button onclick="selectSlotReplan('${t.raw}')" class="flex-1 min-w-[32px] py-1 flex items-center justify-center bg-blue-50 hover:bg-blue-500 text-blue-600 hover:text-white border border-blue-200 hover:border-blue-500 text-[10px] font-black rounded transition-all active:scale-95">T${t.tier}</button>`).join('')}
                            </div>
                        </div>`;
                        }
                    }).join('')}
                </div>
            </div>`;
    });

    out.innerHTML = clusterHtml + html;
}

function setFilterReplan(filter) {
    activeReplanBlockFilter = filter;
    calculateAvailableSlotsReplan();
}

function selectSlotReplan(fullSlot) {
    const now = new Date();
    const timeStr = now.getHours().toString().padStart(2, '0') + ":" + now.getMinutes().toString().padStart(2, '0') + ":" + now.getSeconds().toString().padStart(2, '0');
    const matchInfo = currentReplanMatches[0];
    const info = matchInfo ? `<span class="font-bold text-slate-700">${(matchInfo.service || "").toUpperCase()}</span><br/><span class="text-[10px] text-slate-500">${(matchInfo.carrier || "").toUpperCase()}</span>` : "-";
    
    selectedFullSlotsHistory.unshift({ time: timeStr, unit: currentReplanUnit || "N/A", fullSlot: fullSlot.trim(), info: info });

    // Copy to clipboard
    try {
        navigator.clipboard.writeText(fullSlot.trim()).then(() => {
            showReplanToast(`Copied: ${fullSlot.trim()}`);
        });
    } catch(err) {
        const tempInput = document.createElement("input");
        tempInput.value = fullSlot.trim();
        document.body.appendChild(tempInput);
        tempInput.select();
        document.execCommand("copy");
        document.body.removeChild(tempInput);
        showReplanToast(`Copied: ${fullSlot.trim()}`);
    }

    calculateAvailableSlotsReplan();
    updateHistoryTableReplan();
}

function showReplanToast(msg) {
    const toast = document.getElementById("replanToast");
    const toastMsg = document.getElementById("replanToastMsg");
    if(!toast || !toastMsg) return;
    
    toastMsg.innerText = msg;
    
    toast.classList.remove('bottom-[-100px]', 'opacity-0');
    toast.classList.add('bottom-8', 'opacity-100');

    setTimeout(() => {
        toast.classList.remove('bottom-8', 'opacity-100');
        toast.classList.add('bottom-[-100px]', 'opacity-0');
    }, 2500);
}

function updateHistoryTableReplan() {
    const tbody = document.getElementById('replanHistoryBody');
    if (!tbody) return;
    if (selectedFullSlotsHistory.length === 0) {
        tbody.innerHTML = '<tr><td colspan="3" class="px-4 py-8 text-center text-slate-400 italic">No slots selected yet.</td></tr>';
        return;
    }
    tbody.innerHTML = selectedFullSlotsHistory.map((h, i) => `
        <tr class="hover:bg-slate-50 transition-colors ${i === 0 ? 'bg-blue-50/50' : ''}">
            <td class="px-4 py-3 font-mono text-[10px] text-slate-500 font-bold">${h.time}</td>
            <td class="px-4 py-3">
                <span class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-800 border border-blue-200 mb-1">${h.unit}</span>
                <div class="text-[11px] font-mono font-black text-slate-800">${h.fullSlot}</div>
            </td>
            <td class="px-4 py-3 text-[10px] leading-tight">${h.info}</td>
        </tr>`).join('');
}

function renderEmptyStateReplan() {
    parsedContainersReplan = [];
    parsedHeadersReplan = [];
    selectedContainerIdxReplan = 0;

    const slotDisplay = document.getElementById('replanSlotDisplay');
    const pContainer = document.getElementById('replanPreviewContainer');
    const filterContainer = document.getElementById('replanFilterContainer');
    
    if(slotDisplay) slotDisplay.innerHTML = `<div class="flex flex-col items-center justify-center py-20 text-slate-400"><span class="material-symbols-outlined text-6xl mb-4 text-slate-300">dns</span><p class="text-sm font-medium">Waiting for data input...</p></div>`;
    if(pContainer) pContainer.innerHTML = `<table class="w-full text-left text-xs"><thead class="bg-slate-50"><tr><th class="px-4 py-3 font-semibold text-slate-500">Key</th><th class="px-4 py-3 font-semibold text-slate-500">Value</th></tr></thead><tbody><tr><td colspan="2" class="text-center italic p-6 text-slate-400">Waiting for data paste...</td></tr></tbody></table>`;
    
    const slotHeader = document.getElementById('replanSlotHeaderUnit');
    if (slotHeader) slotHeader.innerHTML = 'Recommended Slots';
    const badgeEl = document.getElementById('replanComparisonBadge');
    if (badgeEl) badgeEl.innerHTML = '';

    closeAnalysisModal();
    if(filterContainer) filterContainer.classList.add('hidden');
}

function clearReplanInput() {
    const input = document.getElementById('rawInput');
    if(input) input.value = "";
    activeReplanBlockFilter = 'ALL';
    parsedContainersReplan = [];
    parsedHeadersReplan = [];
    selectedContainerIdxReplan = 0;
    renderEmptyStateReplan();
}

function clearReplanHistory() {
    if(confirm("Clear all selection history?")) {
        selectedFullSlotsHistory = [];
        updateHistoryTableReplan();
        if (currentReplanMatches.length > 0) calculateAvailableSlotsReplan();
    }
}

// Event listeners for Modal close
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAnalysisModal();
});

document.addEventListener('DOMContentLoaded', () => {
    const modal = document.getElementById('analysisModal');
    if(modal) {
        modal.addEventListener('click', (e) => {
            if(e.target === modal) closeAnalysisModal();
        });
    }
});
