import { parse } from './markdown.mjs';
(function () {
  'use strict';

  var API_URL = '/api/board';
  var POLL_INTERVAL_MS = 15000;
  var FETCH_TIMEOUT_MS = 10000;
  var TOAST_DURATION_MS = 3200;

  var CN_NUMERALS = [
    '',
    '一',
    '二',
    '三',
    '四',
    '五',
    '六',
    '七',
    '八',
    '九',
    '十',
    '十一',
    '十二',
    '十三'
  ];

  var CANONICAL_STATUSES = [
    { key: '已验证', tone: 'verified' },
    { key: '已实现', tone: 'done' },
    { key: '部分实现', tone: 'partial' },
    { key: '待验证', tone: 'verify' },
    { key: '待决策', tone: 'decide' },
    { key: '仅模拟', tone: 'mock' },
    { key: '未开放', tone: 'closed' },
    { key: '缺失', tone: 'missing' },
    { key: '明确禁止', tone: 'forbid' }
  ];

  var STATUS_TONE_MAP = { '已完成':'done', '已交付':'done', '进行中':'partial', '未开始':'closed', '待验收':'verify', '阻塞':'missing', '已阻塞':'missing' };
  for (var i = 0; i < CANONICAL_STATUSES.length; i++) {
    STATUS_TONE_MAP[CANONICAL_STATUSES[i].key] = CANONICAL_STATUSES[i].tone;
  }

  var LINK_PATTERN = /\[([^\]\r\n]+)\]\(([^)\s\r\n]+)\)/g;
  var CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
  var localProject = null;

  var state = {
    board: null,
    stats: null,
    rawFingerprint: '',
    selectedStatuses: new Set(),
    searchQuery: '',
    lastSuccessAt: null,
    lastCheckedAt: null,
    consecutiveFailures: 0,
    lastError: '',
    isStale: false,
    isFetching: false,
    sectionDistExpanded: true,
    activeSectionNumber: null,
    pollTimerId: null,
    toastTimerId: null,
    scrollSpyLockUntil: 0,
    scrollRafPending: false,
    hiddenSince: null
  };

  var dom = {};

  function cacheDomRefs() {
    dom.body = document.body;
    dom.sidebarSyncBadge = document.getElementById('sidebar-sync-badge');
    dom.sidebarSyncText = document.getElementById('sidebar-sync-text');
    dom.tocList = document.getElementById('toc-list');
    dom.compactTocBar = document.getElementById('compact-toc-bar');
    dom.compactTocNumerals = document.getElementById('compact-toc-numerals');
    dom.compactTocToggle = document.getElementById('compact-toc-toggle');
    dom.compactTocDrawer = document.getElementById('compact-toc-drawer');
    dom.compactTocDrawerList = document.getElementById('compact-toc-drawer-list');

    dom.staleBanner = document.getElementById('stale-banner');
    dom.staleBannerDetail = document.getElementById('stale-banner-detail');
    dom.staleRetryBtn = document.getElementById('stale-retry-btn');

    dom.boardTitle = document.getElementById('board-title');
    dom.boardSubtitle = document.getElementById('board-subtitle');
    dom.syncIndicator = document.getElementById('sync-indicator');
    dom.syncIndicatorText = document.getElementById('sync-indicator-text');
    dom.refreshBtn = document.getElementById('refresh-btn');

    dom.boardStatePanel = document.getElementById('board-state-panel');
    dom.statePanelTitle = document.getElementById('state-panel-title');
    dom.statePanelMessage = document.getElementById('state-panel-message');
    dom.stateRetryBtn = document.getElementById('state-retry-btn');

    dom.overviewRegion = document.getElementById('overview-region');
    dom.followup = document.getElementById('board-followup');
    dom.boardSummary = document.getElementById('board-summary');
    dom.pendingStatePill = document.getElementById('pending-state-pill');
    dom.metaRevision = document.getElementById('meta-revision');
    dom.metaHead = document.getElementById('meta-head');
    dom.metaUpdated = document.getElementById('meta-updated');
    dom.metaPendingSummary = document.getElementById('meta-pending-summary');
    dom.metaPendingList = document.getElementById('meta-pending-list');

    dom.overviewMetrics = document.getElementById('overview-metrics');
    dom.statusStackedBar = document.getElementById('status-stacked-bar');
    dom.statusCardsGrid = document.getElementById('status-cards-grid');
    dom.toggleSectionDistBtn = document.getElementById('toggle-section-dist-btn');
    dom.sectionDistGrid = document.getElementById('section-dist-grid');

    dom.filterBar = document.getElementById('filter-bar');
    dom.searchInput = document.getElementById('search-input');
    dom.searchClearBtn = document.getElementById('search-clear-btn');
    dom.filterResultSummary = document.getElementById('filter-result-summary');
    dom.clearAllFiltersBtn = document.getElementById('clear-all-filters-btn');
    dom.filterStatusChips = document.getElementById('filter-status-chips');

    dom.sectionsContainer = document.getElementById('sections-container');
    dom.emptyFilterState = document.getElementById('empty-filter-state');
    dom.emptyFilterDesc = document.getElementById('empty-filter-desc');
    dom.emptyClearBtn = document.getElementById('empty-clear-btn');

    dom.updateToast = document.getElementById('update-toast');
    dom.updateToastText = document.getElementById('update-toast-text');
  }

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    return node;
  }

  function clearNode(node) {
    if (!node) {
      return;
    }
    if (typeof node.replaceChildren === 'function') {
      node.replaceChildren();
      return;
    }
    while (node.firstChild) {
      node.removeChild(node.firstChild);
    }
  }

  function formatTime(date) {
    if (!(date instanceof Date) || isNaN(date.getTime())) {
      return '-';
    }
    var h = String(date.getHours()).padStart(2, '0');
    var m = String(date.getMinutes()).padStart(2, '0');
    var s = String(date.getSeconds()).padStart(2, '0');
    return h + ':' + m + ':' + s;
  }

  function toChineseNumeral(num) {
    var n = Number(num);
    if (Number.isInteger(n) && n >= 1 && n < CN_NUMERALS.length) {
      return CN_NUMERALS[n];
    }
    return String(num);
  }

  function getStatusTone(statusKey) {
    if (Object.prototype.hasOwnProperty.call(STATUS_TONE_MAP, statusKey)) {
      return STATUS_TONE_MAP[statusKey];
    }
    return 'other';
  }

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function parseSearchTerms(query) {
    if (typeof query !== 'string') {
      return [];
    }
    var trimmed = query.trim();
    if (!trimmed) {
      return [];
    }
    var rawParts = trimmed.split(/\s+/);
    var terms = [];
    var seen = new Set();
    for (var i = 0; i < rawParts.length; i++) {
      var lower = rawParts[i].toLowerCase();
      if (lower && !seen.has(lower)) {
        seen.add(lower);
        terms.push(lower);
      }
    }
    return terms;
  }

  function validateAllowedHref(rawUrl) {
    if (typeof rawUrl !== 'string') {
      return null;
    }
    var urlText = rawUrl.trim();
    if (!urlText || CONTROL_CHAR_PATTERN.test(urlText)) {
      return null;
    }

    if (urlText.startsWith('https://github.com/')) {
      try {
        var parsedGh = new URL(urlText);
        if (
          parsedGh.protocol === 'https:' &&
          parsedGh.hostname === 'github.com' &&
          parsedGh.port === '' &&
          parsedGh.username === '' &&
          parsedGh.password === ''
        ) {
          return { href: parsedGh.href, kind: 'github' };
        }
      } catch (_err) {
        return null;
      }
      return null;
    }

    if (
      !localProject && urlText.indexOf('/files/') === 0 &&
      urlText.indexOf('//') !== 0 &&
      urlText.indexOf('\\') === -1
    ) {
      try {
        var parsedFile = new URL(urlText, 'http://localhost');
        if (
          parsedFile.origin === 'http://localhost' &&
          parsedFile.pathname.indexOf('/files/') === 0
        ) {
          return {
            href: parsedFile.pathname + parsedFile.search + parsedFile.hash,
            kind: 'file'
          };
        }
      } catch (_err2) {
        return null;
      }
    }

    return null;
  }

  function appendHighlightedText(parent, text, searchTerms) {
    var content = String(text || '');
    if (!content) {
      return;
    }
    if (!searchTerms || searchTerms.length === 0) {
      parent.appendChild(document.createTextNode(content));
      return;
    }

    var patternSource = searchTerms.map(escapeRegExp).join('|');
    if (!patternSource) {
      parent.appendChild(document.createTextNode(content));
      return;
    }

    var regex = new RegExp('(' + patternSource + ')', 'gi');
    var lastIndex = 0;
    var match;
    while ((match = regex.exec(content)) !== null) {
      if (match.index > lastIndex) {
        parent.appendChild(
          document.createTextNode(content.slice(lastIndex, match.index))
        );
      }
      if (match[0].length === 0) {
        regex.lastIndex += 1;
        continue;
      }
      var mark = el('mark', 'search-mark', match[0]);
      parent.appendChild(mark);
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < content.length) {
      parent.appendChild(document.createTextNode(content.slice(lastIndex)));
    }
  }

  function appendRichText(parent, rawText, searchTerms) {
    var text = String(rawText || '');
    if (!text) {
      return;
    }

    LINK_PATTERN.lastIndex = 0;
    var lastIndex = 0;
    var match;
    while ((match = LINK_PATTERN.exec(text)) !== null) {
      if (match.index > lastIndex) {
        appendHighlightedText(
          parent,
          text.slice(lastIndex, match.index),
          searchTerms
        );
      }

      var label = match[1];
      var rawHref = match[2];
      var validated = validateAllowedHref(rawHref);
      if (validated) {
        var anchor = el('a', 'cell-link cell-link--' + validated.kind);
        anchor.href = validated.href;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        appendHighlightedText(anchor, label, searchTerms);
        parent.appendChild(anchor);
      } else {
        appendHighlightedText(parent, match[0], searchTerms);
      }

      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < text.length) {
      appendHighlightedText(parent, text.slice(lastIndex), searchTerms);
    }
  }

  function extractSearchableString(rawText) {
    var text = String(rawText || '');
    if (!text) {
      return '';
    }
    var parts = [text];
    LINK_PATTERN.lastIndex = 0;
    var match;
    while ((match = LINK_PATTERN.exec(text)) !== null) {
      parts.push(match[1], match[2]);
    }
    return parts.join(' ').toLowerCase();
  }

  function formatSectionTitle(number, rawTitle) {
    var title = String(rawTitle || '').trim();
    if (!title) {
      return '第' + toChineseNumeral(number) + '节';
    }
    var cn = toChineseNumeral(number);
    var stripped = title
      .replace(new RegExp('^第\\s*' + escapeRegExp(cn) + '\\s*节[：:、.\\s]*'), '')
      .replace(new RegExp('^' + escapeRegExp(cn) + '\\s*[、.．:：]\\s*'), '')
      .replace(new RegExp('^' + escapeRegExp(String(number)) + '\\s*[、.．:：]\\s*'), '')
      .trim();
    return stripped || title;
  }

  function parseStatusValue(rawCell) {
    var trimmed = String(rawCell || '').trim();
    if (!trimmed) {
      return '';
    }
    if (Object.prototype.hasOwnProperty.call(STATUS_TONE_MAP, trimmed)) {
      return trimmed;
    }
    for (var i = 0; i < CANONICAL_STATUSES.length; i++) {
      var candidate = CANONICAL_STATUSES[i].key;
      if (
        trimmed === candidate ||
        trimmed.indexOf(candidate + ' ') === 0 ||
        trimmed.indexOf(candidate + '（') === 0 ||
        trimmed.indexOf(candidate + '(') === 0
      ) {
        return candidate;
      }
    }
    return trimmed;
  }

  function detectStatusColIndex(columns, rows) {
    for (var i = 0; i < columns.length; i++) {
      if (String(columns[i]).trim() === '状态') {
        return i;
      }
    }
    for (var j = 0; j < columns.length; j++) {
      var header = String(columns[j]).trim();
      if (header.indexOf('状态') !== -1) {
        for (var r = 0; r < rows.length; r++) {
          var cellVal = String(rows[r][j] || '').trim();
          if (Object.prototype.hasOwnProperty.call(STATUS_TONE_MAP, cellVal)) {
            return j;
          }
        }
      }
    }
    return -1;
  }

  function detectIdColIndex(columns) {
    for (var i = 0; i < columns.length; i++) {
      var h = String(columns[i]).trim();
      if (/^(?:id|编号|项\s*id|.*id)$/i.test(h)) {
        return i;
      }
    }
    return -1;
  }

  function sanitizeKeyToken(text) {
    return String(text || '')
      .trim()
      .replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5]/g, '_')
      .slice(0, 64);
  }

  function normalizeBoardPayload(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('接口返回格式非法：根节点必须为对象');
    }
    if (!Array.isArray(payload.sections)) {
      throw new Error('接口返回格式非法：缺少 sections 数组');
    }

    var rawPending = Array.isArray(payload.pending) ? payload.pending : [];
    var pending = [];
    for (var p = 0; p < rawPending.length; p++) {
      var sha = String(rawPending[p] == null ? '' : rawPending[p]).trim();
      if (sha) {
        pending.push(sha);
      }
    }

    var normalizedSections = payload.sections.map(function (sec, originalIdx) {
      if (!sec || typeof sec !== 'object') {
        throw new Error('章节数据项格式无效');
      }
      var num = Number(sec.number);
      if (!Number.isFinite(num)) {
        num = originalIdx + 1;
      }
      var rawTitle = String(sec.title == null ? '' : sec.title).trim();
      var cnNum = toChineseNumeral(num);
      var displayTitle = formatSectionTitle(num, rawTitle);

      var rawNotes = Array.isArray(sec.notes) ? sec.notes : [];
      var notes = [];
      for (var n = 0; n < rawNotes.length; n++) {
        var noteText = String(rawNotes[n] == null ? '' : rawNotes[n]).trim();
        if (noteText) {
          notes.push({
            text: noteText,
            searchText: extractSearchableString(noteText)
          });
        }
      }

      var rawTables = Array.isArray(sec.tables) ? sec.tables : [];
      var tables = rawTables.map(function (tbl, tableIdx) {
        var tableObj = tbl && typeof tbl === 'object' ? tbl : {};
        var tableTitle = String(tableObj.title == null ? '' : tableObj.title).trim();
        var columns = Array.isArray(tableObj.columns)
          ? tableObj.columns.map(function (c) {
              return String(c == null ? '' : c).trim();
            })
          : [];
        var rawRows = Array.isArray(tableObj.rows) ? tableObj.rows : [];
        var statusColIndex = detectStatusColIndex(columns, rawRows);
        var idColIndex = detectIdColIndex(columns);

        var rows = rawRows.map(function (rawRow, rowIdx) {
          var rowArr = Array.isArray(rawRow) ? rawRow : [];
          var cells = [];
          var cellSearchParts = [];
          var colLen = Math.max(columns.length, rowArr.length);
          for (var c = 0; c < colLen; c++) {
            var cellStr = String(rowArr[c] == null ? '' : rowArr[c]);
            cells.push(cellStr);
            cellSearchParts.push(extractSearchableString(cellStr));
          }
          var statusValue =
            statusColIndex >= 0 ? parseStatusValue(cells[statusColIndex]) : '';
          var rowId =
            idColIndex >= 0 ? String(cells[idColIndex] || '').trim() : '';
          var rowKey =
            's' +
            num +
            '-t' +
            tableIdx +
            '-' +
            (rowId ? 'id-' + sanitizeKeyToken(rowId) + '-' + rowIdx : 'r' + rowIdx);

          return {
            rowKey: rowKey,
            cells: cells,
            status: statusValue,
            searchText: cellSearchParts.join(' ')
          };
        });

        return {
          tableKey: 's' + num + '-t' + tableIdx,
          title: tableTitle,
          titleSearchText: tableTitle.toLowerCase(),
          columns: columns,
          statusColIndex: statusColIndex,
          idColIndex: idColIndex,
          rows: rows
        };
      });

      return {
        originalIdx: originalIdx,
        number: num,
        cnNum: cnNum,
        rawTitle: rawTitle,
        displayTitle: displayTitle,
        titleSearchText: (cnNum + ' ' + rawTitle + ' ' + displayTitle).toLowerCase(),
        notes: notes,
        tables: tables
      };
    });

    normalizedSections.sort(function (a, b) {
      if (a.number !== b.number) {
        return a.number - b.number;
      }
      return a.originalIdx - b.originalIdx;
    });

    return {
      title: String(payload.title == null ? '项目进度看板' : payload.title).trim() || '项目进度看板',
      summary: String(payload.summary == null ? '' : payload.summary).trim(),
      updated: String(payload.updated == null ? '' : payload.updated).trim(),
      revision: String(payload.revision == null ? '' : payload.revision).trim(),
      source: payload.source, accepted: payload.accepted, reviewed: payload.reviewed,
      head: String(payload.head == null ? '' : payload.head).trim(),
      pending: pending,
      sections: normalizedSections
    };
  }

  function createEmptyStatusMap() {
    var map = new Map();
    for (var i = 0; i < CANONICAL_STATUSES.length; i++) {
      map.set(CANONICAL_STATUSES[i].key, 0);
    }
    return map;
  }

  function computeBoardStats(board) {
    var statusCounts = createEmptyStatusMap();
    var extraStatuses = [];
    var tableCount = 0;
    var totalRows = 0;
    var totalStatusRows = 0;
    var sectionStats = new Map();

    for (var s = 0; s < board.sections.length; s++) {
      var section = board.sections[s];
      var secStatusCounts = createEmptyStatusMap();
      var secRows = 0;
      var secStatusRows = 0;

      for (var t = 0; t < section.tables.length; t++) {
        var table = section.tables[t];
        tableCount += 1;
        for (var r = 0; r < table.rows.length; r++) {
          var row = table.rows[r];
          totalRows += 1;
          secRows += 1;
          if (table.statusColIndex >= 0 && row.status) {
            totalStatusRows += 1;
            secStatusRows += 1;
            if (!statusCounts.has(row.status)) {
              statusCounts.set(row.status, 0);
              extraStatuses.push(row.status);
            }
            statusCounts.set(row.status, statusCounts.get(row.status) + 1);
            secStatusCounts.set(
              row.status,
              (secStatusCounts.get(row.status) || 0) + 1
            );
          }
        }
      }

      sectionStats.set(section.number, {
        totalRows: secRows,
        statusRows: secStatusRows,
        statusCounts: secStatusCounts
      });
    }

    var orderedStatusKeys = CANONICAL_STATUSES.map(function (item) {
      return item.key;
    }).concat(extraStatuses).filter(key => statusCounts.get(key) > 0);

    return {
      sectionCount: board.sections.length,
      tableCount: tableCount,
      totalRows: totalRows,
      totalStatusRows: totalStatusRows,
      statusCounts: statusCounts,
      orderedStatusKeys: orderedStatusKeys,
      sectionStats: sectionStats
    };
  }

  function matchesAllTerms(text, terms) {
    for (var i = 0; i < terms.length; i++) {
      if (text.indexOf(terms[i]) === -1) {
        return false;
      }
    }
    return true;
  }

  function filterBoard(board, selectedStatuses, searchQuery) {
    var terms = parseSearchTerms(searchQuery);
    var hasStatusFilter = selectedStatuses.size > 0;
    var hasSearch = terms.length > 0;
    var isFiltered = hasStatusFilter || hasSearch;

    var matchedRowsTotal = 0;
    var matchedSectionsCount = 0;
    var sectionResults = [];

    for (var s = 0; s < board.sections.length; s++) {
      var section = board.sections[s];
      var secTotalRows = 0;
      var secMatchedRows = 0;
      var sectionTitleMatched =
        hasSearch && matchesAllTerms(section.titleSearchText, terms);

      var visibleNotes = [];
      for (var n = 0; n < section.notes.length; n++) {
        var note = section.notes[n];
        if (!hasStatusFilter) {
          if (
            !hasSearch ||
            sectionTitleMatched ||
            matchesAllTerms(note.searchText, terms)
          ) {
            visibleNotes.push(note);
          }
        }
      }

      var visibleTables = [];
      for (var t = 0; t < section.tables.length; t++) {
        var table = section.tables[t];
        secTotalRows += table.rows.length;

        var tableTitleMatched =
          hasSearch &&
          (sectionTitleMatched ||
            matchesAllTerms(
              section.titleSearchText + ' ' + table.titleSearchText,
              terms
            ));

        var matchedRows = [];
        for (var r = 0; r < table.rows.length; r++) {
          var row = table.rows[r];
          if (hasStatusFilter) {
            if (table.statusColIndex < 0 || !selectedStatuses.has(row.status)) {
              continue;
            }
          }
          if (hasSearch && !tableTitleMatched) {
            var combined =
              section.titleSearchText +
              ' ' +
              table.titleSearchText +
              ' ' +
              row.searchText;
            if (!matchesAllTerms(combined, terms)) {
              continue;
            }
          }
          matchedRows.push(row);
        }

        if (!isFiltered || matchedRows.length > 0 || (!hasStatusFilter && tableTitleMatched)) {
          visibleTables.push({
            table: table,
            rows: matchedRows
          });
          secMatchedRows += matchedRows.length;
        }
      }

      var sectionVisible =
        !isFiltered ||
        visibleTables.length > 0 ||
        visibleNotes.length > 0 ||
        (!hasStatusFilter && sectionTitleMatched);

      if (sectionVisible) {
        matchedSectionsCount += 1;
      }
      matchedRowsTotal += secMatchedRows;

      sectionResults.push({
        section: section,
        visible: sectionVisible,
        totalRows: secTotalRows,
        matchedRows: secMatchedRows,
        visibleNotes: visibleNotes,
        visibleTables: visibleTables
      });
    }

    return {
      isFiltered: isFiltered,
      terms: terms,
      matchedRowsTotal: matchedRowsTotal,
      matchedSectionsCount: matchedSectionsCount,
      sectionResults: sectionResults
    };
  }

  function updateSyncStatusUI() {
    var hasBoard = Boolean(state.board);
    if (state.isStale && hasBoard) {
      dom.body.classList.add('is-stale');
      dom.sidebarSyncBadge.setAttribute('data-state', 'stale');
      dom.sidebarSyncText.textContent = '同步异常（陈旧）';

      dom.syncIndicator.setAttribute('data-state', 'stale');
      dom.syncIndicatorText.textContent =
        '同步失败 · 最后成功 ' + formatTime(state.lastSuccessAt);

      dom.staleBanner.hidden = false;
      dom.staleBannerDetail.textContent =
        '最近一次成功同步于 ' +
        formatTime(state.lastSuccessAt) +
        '；已连续失败 ' +
        state.consecutiveFailures +
        ' 次（' +
        (state.lastError || '网络或接口异常') +
        '）。每 ' +
        Math.round(POLL_INTERVAL_MS / 1000) +
        ' 秒自动重试，请勿将当前页面视为最新实时状态。';
    } else if (hasBoard) {
      dom.body.classList.remove('is-stale');
      dom.staleBanner.hidden = true;

      dom.sidebarSyncBadge.setAttribute('data-state', 'ok');
      dom.sidebarSyncText.textContent = '已读取 ' + formatTime(state.lastSuccessAt);

      dom.syncIndicator.setAttribute('data-state', 'ok');
      dom.syncIndicatorText.textContent =
        '自动读取 · ' + formatTime(state.lastSuccessAt);
    } else if (state.lastError) {
      dom.body.classList.add('is-stale');
      dom.sidebarSyncBadge.setAttribute('data-state', 'stale');
      dom.sidebarSyncText.textContent = '加载失败';

      dom.syncIndicator.setAttribute('data-state', 'stale');
      dom.syncIndicatorText.textContent = '加载 /api/board 失败';
    } else {
      dom.body.classList.remove('is-stale');
      dom.sidebarSyncBadge.setAttribute('data-state', 'loading');
      dom.sidebarSyncText.textContent = '正在连接…';
      dom.syncIndicator.setAttribute('data-state', 'loading');
      dom.syncIndicatorText.textContent = '正在拉取 /api/board…';
    }

    if (dom.refreshBtn) {
      dom.refreshBtn.disabled = state.isFetching;
      dom.refreshBtn.textContent = state.isFetching ? '刷新中…' : '立即刷新';
    }
    if (dom.staleRetryBtn) {
      dom.staleRetryBtn.disabled = state.isFetching;
    }
  }

  function renderInitialStatePanel(mode, errorMessage) {
    if (mode === 'hidden') {
      dom.boardStatePanel.hidden = true;
      dom.boardStatePanel.classList.remove('is-error');
      return;
    }
    dom.boardStatePanel.hidden = false;
    if (mode === 'error') {
      dom.boardStatePanel.classList.add('is-error');
      dom.statePanelTitle.textContent = '无法获取看板数据（/api/board）';
      dom.statePanelMessage.textContent =
        '错误详情：' +
        (errorMessage || '未知错误') +
        '。看板禁止展示虚构或硬编码数据，请确认服务正常后重试或查看 PROGRESS.md 原件。';
      dom.stateRetryBtn.hidden = false;
    } else {
      dom.boardStatePanel.classList.remove('is-error');
      dom.statePanelTitle.textContent = '正在读取看板数据';
      dom.statePanelMessage.textContent = '正在请求同源接口 /api/board，请稍候…';
      dom.stateRetryBtn.hidden = true;
    }
  }

  function toggleStatusSelection(statusKey) {
    if (state.selectedStatuses.has(statusKey)) {
      state.selectedStatuses.delete(statusKey);
    } else {
      state.selectedStatuses.add(statusKey);
    }
    applyFiltersAndRender();
  }

  function clearAllFilters() {
    var hadFilters =
      state.selectedStatuses.size > 0 || state.searchQuery.length > 0;
    state.selectedStatuses.clear();
    state.searchQuery = '';
    if (dom.searchInput) {
      dom.searchInput.value = '';
    }
    if (hadFilters) {
      applyFiltersAndRender();
    }
  }

  function renderIteration(board) {
    var button = document.getElementById('iteration');
    var section = board.sections.find(s => s.tables.some(t => t.title.startsWith('本轮迭代｜')));
    var plan = section && section.tables.find(t => t.title.startsWith('本轮迭代｜'));
    button.hidden = !plan || !plan.rows.length || plan.statusColIndex < 0;
    if (button.hidden) return;
    var total = plan.rows.length;
    var done = plan.rows.filter(r => ['已实现','已验证','已完成','已交付'].includes(r.status)).length;
    button.setAttribute('aria-controls','section-' + section.number);
    var arc = document.getElementById('arc');
    arc.setAttribute('stroke-dasharray', (done * 100 / total) + ' 100');
    arc.setAttribute('opacity', done ? '1' : '0');
    document.getElementById('iteration-name').textContent = plan.title.split('｜').slice(1).join('｜');
    document.getElementById('iteration-percent').textContent = (done === total ? 100 : Math.min(99, Math.round(done * 100 / total))) + '%';
    document.getElementById('iteration-count').textContent = '已完成 ' + done + ' / ' + total + ' 项';
    button.onclick = function () {
      clearAllFilters();
      scrollToSection(section.number);
    };
  }

  function renderBrief(board) {
    var decisions = document.getElementById('board-decisions');
    clearNode(dom.boardSummary);
    clearNode(decisions);
    var stage = '';
    for (var line of board.summary.split('\n').filter(Boolean)) {
      var pair = line.split('｜');
      var key = pair.length > 1 ? pair.shift() : '';
      if (key === '当前阶段') { stage = pair.join('｜'); continue; }
      var block = el('div','brief-item');
      block.dataset.topic = key;
      if (key) block.appendChild(el('strong','',key));
      appendRichText(block,pair.join('｜'),[]);
      (['主要阻塞','需要用户决策','需要独立复审'].includes(key) ? decisions : dom.boardSummary).appendChild(block);
    }
    dom.boardSubtitle.textContent = [stage,board.updated].filter(Boolean).join('　·　');
    decisions.hidden = !decisions.childElementCount;
    dom.boardSummary.hidden = !dom.boardSummary.childElementCount;
  }

  function renderOverview(board, stats) {
    dom.overviewRegion.hidden = false;
    dom.filterBar.hidden = false;

    document.title = board.title;
    dom.boardTitle.textContent = board.title;
    renderBrief(board);
    renderIteration(board);

    document.querySelector('.version-card').closest('details').hidden = ![board.source,board.revision,board.accepted,board.reviewed].some(Boolean);
    document.querySelector('.distribution-card').closest('details').hidden = !stats.totalStatusRows;
    dom.metaRevision.textContent = board.revision.slice(0, 8) || '-';
    dom.metaHead.textContent = board.source || '-';
    document.getElementById('meta-accepted').textContent = board.accepted || '-';
    document.getElementById('meta-reviewed').textContent = board.reviewed || '-';
    dom.metaUpdated.textContent = board.updated || '-';

    clearNode(dom.metaPendingList);
    if (!board.head) {
      dom.pendingStatePill.textContent = '未关联 Git';
      dom.metaPendingSummary.textContent = '仅展示文档记录';
    } else if (board.head === '未知') {
      dom.pendingStatePill.textContent = '无法核实';
      dom.metaPendingSummary.textContent = '本地 Git 历史不可用';
    } else if (board.pending.length === 0) {
      dom.pendingStatePill.className = 'pending-pill is-synced';
      dom.pendingStatePill.textContent = '无新增提示';
      dom.metaPendingSummary.textContent = '登记后未检测到业务变更';
    } else {
      dom.pendingStatePill.className = 'pending-pill is-pending';
      dom.pendingStatePill.textContent =
        board.pending.length + ' 个提交供核对';
      dom.metaPendingSummary.textContent =
        '以下 ' + board.pending.length + ' 个提交可在下次交付时合并登记';
      for (var p = 0; p < board.pending.length; p++) {
        dom.metaPendingList.appendChild(
          el('code', 'pending-sha-chip', board.pending[p])
        );
      }
    }

    clearNode(dom.overviewMetrics);
    var metricItems = [
      { label: '章节', value: stats.sectionCount },
      { label: '表格', value: stats.tableCount },
      { label: '记录总数', value: stats.totalRows },
      { label: '含状态记录', value: stats.totalStatusRows }
    ];
    for (var m = 0; m < metricItems.length; m++) {
      var chip = el('span', 'metric-chip');
      chip.appendChild(document.createTextNode(metricItems[m].label + ' '));
      chip.appendChild(el('strong', '', String(metricItems[m].value)));
      dom.overviewMetrics.appendChild(chip);
    }

    renderDistributionCharts(board, stats);
  }

  function renderDistributionCharts(board, stats) {
    clearNode(dom.statusStackedBar);
    var hasFilter = state.selectedStatuses.size > 0;

    if (stats.totalStatusRows === 0) {
      dom.statusStackedBar.appendChild(
        el('div', 'stacked-bar-empty', '当前返回数据中暂无含“状态”列的条目')
      );
    } else {
      for (var i = 0; i < stats.orderedStatusKeys.length; i++) {
        var key = stats.orderedStatusKeys[i];
        var count = stats.statusCounts.get(key) || 0;
        if (count <= 0) {
          continue;
        }
        var tone = getStatusTone(key);
        var pct = (count / stats.totalStatusRows) * 100;
        var seg = el(
          'button',
          'stacked-segment status-tone-' +
            tone +
            (hasFilter && !state.selectedStatuses.has(key) ? ' is-muted' : '')
        );
        seg.type = 'button';
        seg.style.width = pct.toFixed(2) + '%';
        seg.title = key + '：' + count + ' 项（点击筛选）';
        seg.setAttribute('aria-label', key + ' ' + count + ' 项');
        (function (statusKey) {
          seg.addEventListener('click', function () {
            toggleStatusSelection(statusKey);
          });
        })(key);
        dom.statusStackedBar.appendChild(seg);
      }
    }

    var maxCount = 0;
    for (var k = 0; k < stats.orderedStatusKeys.length; k++) {
      var c = stats.statusCounts.get(stats.orderedStatusKeys[k]) || 0;
      if (c > maxCount) {
        maxCount = c;
      }
    }

    clearNode(dom.statusCardsGrid);
    for (var idx = 0; idx < stats.orderedStatusKeys.length; idx++) {
      var statusKey = stats.orderedStatusKeys[idx];
      var statusCount = stats.statusCounts.get(statusKey) || 0;
      var statusTone = getStatusTone(statusKey);
      var isSelected = state.selectedStatuses.has(statusKey);

      var cardBtn = el(
        'button',
        'status-stat-card' + (isSelected ? ' is-selected' : '')
      );
      cardBtn.type = 'button';
      cardBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');

      var topRow = el('div', 'status-stat-top');
      var nameSpan = el('span', 'status-stat-name');
      nameSpan.appendChild(el('span', 'status-swatch status-tone-' + statusTone));
      nameSpan.appendChild(document.createTextNode(statusKey));
      topRow.appendChild(nameSpan);
      cardBtn.appendChild(topRow);

      cardBtn.appendChild(el('div', 'status-stat-count', String(statusCount)));

      var track = el('div', 'status-mini-track');
      var fill = el('div', 'status-mini-fill status-tone-' + statusTone);
      fill.style.width =
        maxCount > 0 && statusCount > 0
          ? Math.max(4, Math.round((statusCount / maxCount) * 100)) + '%'
          : '0%';
      track.appendChild(fill);
      cardBtn.appendChild(track);

      (function (targetKey) {
        cardBtn.addEventListener('click', function () {
          toggleStatusSelection(targetKey);
        });
      })(statusKey);

      dom.statusCardsGrid.appendChild(cardBtn);
    }

    clearNode(dom.sectionDistGrid);
    dom.sectionDistGrid.hidden = !state.sectionDistExpanded;
    dom.toggleSectionDistBtn.textContent = state.sectionDistExpanded
      ? '收起分节分布'
      : '展开分节分布';
    dom.toggleSectionDistBtn.setAttribute(
      'aria-expanded',
      state.sectionDistExpanded ? 'true' : 'false'
    );

    for (var s = 0; s < board.sections.length; s++) {
      var section = board.sections[s];
      var secStat = stats.sectionStats.get(section.number);
      var secLink = el('a', 'sec-dist-item');
      secLink.href = '#section-' + section.number;
      (function (secNum) {
        secLink.addEventListener('click', function (ev) {
          ev.preventDefault();
          scrollToSection(secNum);
        });
      })(section.number);

      var secHead = el('div', 'sec-dist-head');
      secHead.appendChild(
        el('span', 'sec-dist-name', section.cnNum + ' · ' + section.displayTitle)
      );
      secHead.appendChild(
        el('span', 'sec-dist-total', secStat.totalRows + ' 项')
      );
      secLink.appendChild(secHead);

      var secBar = el('div', 'sec-dist-bar');
      var legendParts = [];
      if (secStat.statusRows > 0) {
        for (var sk = 0; sk < stats.orderedStatusKeys.length; sk++) {
          var sKey = stats.orderedStatusKeys[sk];
          var sCnt = secStat.statusCounts.get(sKey) || 0;
          if (sCnt <= 0) {
            continue;
          }
          var sSeg = el('span', 'sec-dist-seg status-tone-' + getStatusTone(sKey));
          sSeg.style.width = ((sCnt / secStat.statusRows) * 100).toFixed(2) + '%';
          sSeg.title = sKey + '：' + sCnt;
          secBar.appendChild(sSeg);
          legendParts.push(sKey + ' ' + sCnt);
        }
      }
      secLink.appendChild(secBar);
      secLink.appendChild(
        el(
          'div',
          'sec-dist-legend',
          legendParts.length > 0 ? legendParts.join(' · ') : '无状态枚举列'
        )
      );

      dom.sectionDistGrid.appendChild(secLink);
    }
  }

  function renderFilterBar(stats, filterResult) {
    var hasSearch = state.searchQuery.trim().length > 0;
    var hasAnyFilter = hasSearch || state.selectedStatuses.size > 0;

    dom.searchClearBtn.hidden = !hasSearch;
    dom.clearAllFiltersBtn.disabled = !hasAnyFilter;

    if (filterResult.isFiltered) {
      dom.filterResultSummary.textContent =
        '命中 ' +
        filterResult.matchedSectionsCount +
        '/' +
        stats.sectionCount +
        ' 节，共 ' +
        filterResult.matchedRowsTotal +
        '/' +
        stats.totalRows +
        ' 条记录';
    } else {
      dom.filterResultSummary.textContent =
        '全部 ' +
        stats.sectionCount +
        ' 节连续展示（共 ' +
        stats.totalRows +
        ' 条记录）';
    }

    const focused = dom.filterStatusChips.contains(document.activeElement) ? document.activeElement : null;
    clearNode(dom.filterStatusChips);
    if (stats.totalStatusRows) {
      var all = el('button', 'filter-chip' + (state.selectedStatuses.size ? '' : ' is-active'), '全部');
      all.type = 'button';
      all.setAttribute('aria-pressed', String(!state.selectedStatuses.size));
      all.onclick = function () { state.selectedStatuses.clear(); applyFiltersAndRender(); };
      dom.filterStatusChips.appendChild(all);
    }
    for (var i = 0; i < stats.orderedStatusKeys.length; i++) {
      var key = stats.orderedStatusKeys[i];
      var count = stats.statusCounts.get(key) || 0;
      var active = state.selectedStatuses.has(key);
      var chip = el('button', 'filter-chip' + (active ? ' is-active' : ''));
      chip.type = 'button';
      chip.setAttribute('aria-pressed', active ? 'true' : 'false');
      chip.dataset.status = key;
      chip.appendChild(document.createTextNode(key));
      chip.appendChild(el('span', 'filter-chip-count', String(count)));

      (function (statusKey) {
        chip.addEventListener('click', function () {
          toggleStatusSelection(statusKey);
        });
      })(key);

      dom.filterStatusChips.appendChild(chip);
    }
    if (focused) {
      const next = Array.from(dom.filterStatusChips.children).find(btn => btn.dataset.status === focused.dataset.status);
      next?.focus({preventScroll:true});
    }
  }

  function renderToc(filterResult) {
    clearNode(dom.tocList);
    clearNode(dom.compactTocNumerals);
    clearNode(dom.compactTocDrawerList);

    for (var i = 0; i < filterResult.sectionResults.length; i++) {
      var res = filterResult.sectionResults[i];
      var section = res.section;
      var dimmed = filterResult.isFiltered && !res.visible;
      var isActive = state.activeSectionNumber === section.number;

      var li = el('li', 'toc-item');
      var link = el(
        'a',
        'toc-item-link' +
          (isActive ? ' is-active' : '') +
          (dimmed ? ' is-dimmed' : '')
      );
      link.href = '#section-' + section.number;
      link.setAttribute('data-toc-section', String(section.number));
      link.title = section.cnNum + '、' + section.displayTitle;
      link.appendChild(el('span', 'toc-num', String(section.number).padStart(2, '0')));
      link.appendChild(el('span', 'toc-label', section.displayTitle));
      var countText = filterResult.isFiltered
        ? res.matchedRows + '/' + res.totalRows
        : String(res.totalRows);
      link.appendChild(el('span', 'toc-count', countText));

      (function (secNum) {
        link.addEventListener('click', function (ev) {
          ev.preventDefault();
          scrollToSection(secNum);
        });
      })(section.number);

      li.appendChild(link);
      dom.tocList.appendChild(li);

      var numBtn = el(
        'a',
        'compact-num-link' +
          (isActive ? ' is-active' : '') +
          (dimmed ? ' is-dimmed' : ''),
        String(section.number).padStart(2, '0')
      );
      numBtn.href = '#section-' + section.number;
      numBtn.setAttribute('data-compact-section', String(section.number));
      numBtn.title = section.cnNum + '、' + section.displayTitle;
      (function (secNum) {
        numBtn.addEventListener('click', function (ev) {
          ev.preventDefault();
          scrollToSection(secNum);
        });
      })(section.number);
      dom.compactTocNumerals.appendChild(numBtn);

      var drawerLi = el('li', 'compact-drawer-item');
      var drawerLink = el(
        'a',
        'compact-drawer-link' + (isActive ? ' is-active' : '')
      );
      drawerLink.href = '#section-' + section.number;
      drawerLink.setAttribute('data-drawer-section', String(section.number));
      drawerLink.appendChild(el('span', 'toc-num', section.cnNum));
      drawerLink.appendChild(el('span', 'toc-label', section.displayTitle));
      (function (secNum) {
        drawerLink.addEventListener('click', function (ev) {
          ev.preventDefault();
          closeCompactDrawer();
          scrollToSection(secNum);
        });
      })(section.number);
      drawerLi.appendChild(drawerLink);
      if (isActive) [link,numBtn,drawerLink].forEach(item => item.setAttribute("aria-current","location"));
      dom.compactTocDrawerList.appendChild(drawerLi);
    }
  }

  function renderSections(stats, filterResult) {
    clearNode(dom.sectionsContainer);
    var visibleCount = 0;

    for (var i = 0; i < filterResult.sectionResults.length; i++) {
      var res = filterResult.sectionResults[i];
      if (!res.visible) {
        continue;
      }
      visibleCount += 1;

      var section = res.section;
      var secStat = stats.sectionStats.get(section.number);

      var secEl = el('section', 'board-section');
      secEl.id = 'section-' + section.number;
      secEl.setAttribute('data-section-number', String(section.number));

      var headerEl = el('div', 'section-header');
      var titleGroup = el('div', 'section-title-group');
      titleGroup.appendChild(
        el('span', 'section-num-pill', '第' + section.cnNum + '节')
      );
      var h2 = el('h2', 'section-title');
      appendHighlightedText(h2, section.displayTitle, filterResult.terms);
      titleGroup.appendChild(h2);
      headerEl.appendChild(titleGroup);

      var metaGroup = el('div', 'section-meta');
      metaGroup.appendChild(
        el(
          'span',
          'section-row-count',
          filterResult.isFiltered
            ? '命中 ' + res.matchedRows + '/' + res.totalRows + ' 项'
            : res.totalRows + ' 项'
        )
      );

      if (secStat && secStat.statusRows > 0) {
        for (var sk = 0; sk < stats.orderedStatusKeys.length; sk++) {
          var sKey = stats.orderedStatusKeys[sk];
          var sCnt = secStat.statusCounts.get(sKey) || 0;
          if (sCnt <= 0) {
            continue;
          }
          var pill = el(
            'button',
            'section-mini-pill status-badge status-badge--' + getStatusTone(sKey),
            sKey + ' ' + sCnt
          );
          pill.type = 'button';
          (function (statusKey) {
            pill.addEventListener('click', function () {
              toggleStatusSelection(statusKey);
            });
          })(sKey);
          metaGroup.appendChild(pill);
        }
      }

      headerEl.appendChild(metaGroup);
      secEl.appendChild(headerEl);

      if (res.visibleNotes.length > 0) {
        var notesUl = el('ul', 'section-notes');
        for (var n = 0; n < res.visibleNotes.length; n++) {
          var noteLi = el('li', 'section-note-item');
          appendRichText(noteLi, res.visibleNotes[n].text, filterResult.terms);
          notesUl.appendChild(noteLi);
        }
        if (section.number !== 1) secEl.appendChild(notesUl);
      }

      if (res.visibleTables.length > 0) {
        var tablesWrap = el('div', 'section-tables');
        for (var t = 0; t < res.visibleTables.length; t++) {
          var tblEntry = res.visibleTables[t];
          var tbl = tblEntry.table;
          var rows = tblEntry.rows;

          var tblCard = el('div', 'table-card');
          tblCard.setAttribute('data-table-key', tbl.tableKey);

          var tblHeadBar = el('div', 'table-card-header');
          var tblTitleEl = el(
            'h3',
            'table-card-title'
          );
          appendHighlightedText(
            tblTitleEl,
            tbl.title || '明细清单',
            filterResult.terms
          );
          tblHeadBar.appendChild(tblTitleEl);
          tblHeadBar.appendChild(
            el(
              'span',
              'table-card-count',
              filterResult.isFiltered
                ? rows.length + '/' + tbl.rows.length + ' 行'
                : rows.length + ' 行'
            )
          );
          var matrix = tbl.columns.join('|') === 'ID|领域|状态|当前可用|接下来要解决';
          if (!matrix) tblCard.appendChild(tblHeadBar);
          else tblCard.classList.add('matrix');

          var scrollWrap = el('div', 'table-scroll');
          var tableEl = el('table', 'data-table');
          var thead = el('thead');
          var headTr = el('tr');
          for (var c = 0; c < tbl.columns.length; c++) {
            if (matrix && (c === 0 || c === 3)) continue;
            var label = matrix ? ['', '能力领域', '当前状态', '', '主要缺口'][c] : tbl.columns[c];
            headTr.appendChild(el('th', '', label));
          }
          thead.appendChild(headTr);
          tableEl.appendChild(thead);

          var tbody = el('tbody');
          for (var r = 0; r < rows.length; r++) {
            var rowObj = rows[r];
            var tr = el('tr');
            tr.setAttribute('data-row-key', rowObj.rowKey);

            for (var colIdx = 0; colIdx < tbl.columns.length; colIdx++) {
              var cellVal =
                colIdx < rowObj.cells.length ? rowObj.cells[colIdx] : '';
              var td = el('td');

              if (matrix && (colIdx === 0 || colIdx === 3)) continue;
              if (matrix && colIdx === 1) {
                var detail = el('details');
                var domain = el('summary');
                appendHighlightedText(domain, cellVal, filterResult.terms);
                detail.appendChild(domain);
                var scope = el('div', 'scope');
                appendRichText(scope, rowObj.cells[0] + ' · ' + rowObj.cells[3], filterResult.terms);
                detail.appendChild(scope);
                detail.open = filterResult.terms.length > 0;
                td.appendChild(detail);
              } else if (colIdx === tbl.statusColIndex) {
                td.className = 'col-status';
                if (rowObj.status) {
                  var badge = el(
                    'span',
                    'status-badge status-badge--' + getStatusTone(rowObj.status)
                  );
                  appendHighlightedText(badge, cellVal, filterResult.terms);
                  td.appendChild(badge);
                } else {
                  appendRichText(td, cellVal, filterResult.terms);
                }
              } else if (colIdx === tbl.idColIndex) {
                td.className = 'col-id';
                var trimmedId = String(cellVal || '').trim();
                if (trimmedId) {
                  var idPill = el('code', 'id-pill');
                  appendHighlightedText(idPill, trimmedId, filterResult.terms);
                  td.appendChild(idPill);
                }
              } else {
                appendRichText(td, cellVal, filterResult.terms);
              }

              tr.appendChild(td);
            }
            tbody.appendChild(tr);
          }

          tableEl.appendChild(tbody);
          scrollWrap.appendChild(tableEl);
          tblCard.appendChild(scrollWrap);
          tablesWrap.appendChild(tblCard);
        }
        secEl.appendChild(tablesWrap);
      } else if (res.visibleNotes.length === 0) {
        secEl.appendChild(el('p', 'section-empty-note', '本节暂无表格记录。'));
      }

      dom.sectionsContainer.appendChild(secEl);
      if (section.number === 1) {
        dom.sectionsContainer.appendChild(dom.followup);
        if (res.visibleNotes.length) secEl.appendChild(notesUl);
      }
    }

    if (!dom.followup.isConnected) dom.sectionsContainer.appendChild(dom.followup);
    if (visibleCount === 0 && filterResult.isFiltered) {
      dom.emptyFilterState.hidden = false;
      var activeParts = [];
      if (state.selectedStatuses.size > 0) {
        activeParts.push(
          '状态=' + Array.from(state.selectedStatuses).join('、')
        );
      }
      if (state.searchQuery.trim()) {
        activeParts.push('关键词="' + state.searchQuery.trim() + '"');
      }
      dom.emptyFilterDesc.textContent =
        '筛选条件（' + activeParts.join(' 且 ') + '）下暂无匹配项。';
    } else {
      dom.emptyFilterState.hidden = true;
    }
  }

  function applyFiltersAndRender() {
    if (!state.board || !state.stats) {
      return;
    }
    var filterResult = filterBoard(
      state.board,
      state.selectedStatuses,
      state.searchQuery
    );
    renderDistributionCharts(state.board, state.stats);
    renderFilterBar(state.stats, filterResult);
    renderToc(filterResult);
    renderSections(state.stats, filterResult);
    updateActiveSectionFromScroll();
  }

  function captureReadingAnchor() {
    var scrollY = window.scrollY || window.pageYOffset || 0;
    if (scrollY < 48 || !dom.sectionsContainer) {
      return { mode: 'top', scrollY: scrollY };
    }

    var threshold = 110;
    if (dom.filterBar && !dom.filterBar.hidden && dom.filterBar.getBoundingClientRect) {
      var filterRect = dom.filterBar.getBoundingClientRect();
      if (filterRect.bottom > 0 && filterRect.bottom < window.innerHeight * 0.6) {
        threshold = filterRect.bottom + 6;
      }
    }

    var candidates = dom.sectionsContainer.querySelectorAll(
      'tr[data-row-key], .table-card[data-table-key], .board-section[data-section-number]'
    );
    for (var i = 0; i < candidates.length; i++) {
      var node = candidates[i];
      var rect = node.getBoundingClientRect();
      if (rect.bottom > threshold) {
        var attrName = node.hasAttribute('data-row-key')
          ? 'data-row-key'
          : node.hasAttribute('data-table-key')
            ? 'data-table-key'
            : 'data-section-number';
        return {
          mode: 'anchor',
          attrName: attrName,
          attrVal: node.getAttribute(attrName),
          top: rect.top,
          scrollY: scrollY
        };
      }
    }

    return { mode: 'scroll', scrollY: scrollY };
  }

  function restoreReadingAnchor(anchor) {
    if (!anchor || anchor.mode === 'top') {
      return;
    }
    if (anchor.mode === 'anchor' && anchor.attrName && anchor.attrVal && dom.sectionsContainer) {
      var target = dom.sectionsContainer.querySelector(
        '[' + anchor.attrName + '="' + anchor.attrVal + '"]'
      );
      if (target) {
        var nextRect = target.getBoundingClientRect();
        var delta = nextRect.top - anchor.top;
        if (Math.abs(delta) > 1) {
          var currentY = window.scrollY || window.pageYOffset || 0;
          window.scrollTo(0, Math.max(0, currentY + delta));
        }
        return;
      }
    }
    window.scrollTo(0, anchor.scrollY);
  }

  function setActiveTocSection(sectionNumber) {

    if (state.activeSectionNumber === sectionNumber) return;
    state.activeSectionNumber = sectionNumber;

    var allLinks = document.querySelectorAll(
      '[data-toc-section], [data-compact-section], [data-drawer-section]'
    );
    for (var i = 0; i < allLinks.length; i++) {
      var elLink = allLinks[i];
      var num =
        elLink.getAttribute('data-toc-section') ||
        elLink.getAttribute('data-compact-section') ||
        elLink.getAttribute('data-drawer-section');
      if (String(sectionNumber) === String(num)) {
        elLink.setAttribute('aria-current', 'location');
        elLink.classList.add('is-active');
      } else {
        elLink.removeAttribute('aria-current');
        elLink.classList.remove('is-active');
      }
    }
  }

  function updateActiveSectionFromScroll() {
    if (Date.now() < state.scrollSpyLockUntil || !dom.sectionsContainer) {
      return;
    }
    var sections = dom.sectionsContainer.querySelectorAll('.board-section');
    if (!sections || sections.length === 0) {
      return;
    }

    var threshold = 135;
    if (dom.filterBar && !dom.filterBar.hidden && dom.filterBar.getBoundingClientRect) {
      var fRect = dom.filterBar.getBoundingClientRect();
      dom.filterBar.classList.toggle('is-stuck', fRect.top <= parseFloat(getComputedStyle(dom.filterBar).top) + 1);
      if (fRect.bottom > 0 && fRect.bottom < window.innerHeight * 0.5) {
        threshold = fRect.bottom + 24;
      }
    }

    var activeNum = Number(sections[0].getAttribute('data-section-number'));
    for (var i = 0; i < sections.length; i++) {
      var rect = sections[i].getBoundingClientRect();
      if (rect.top <= threshold) {
        activeNum = Number(sections[i].getAttribute('data-section-number'));
      } else {
        break;
      }
    }
    setActiveTocSection(activeNum);
  }

  function scrollToSection(sectionNumber) {
    var target = document.getElementById('section-' + sectionNumber);
    if (!target) {
      return;
    }
    state.scrollSpyLockUntil = Date.now() + 650;
    setActiveTocSection(sectionNumber);
    if (typeof target.scrollIntoView === 'function') {
      const inset = dom.filterBar.offsetHeight + parseFloat(getComputedStyle(dom.filterBar).top) + 16;
      window.scrollTo({top: window.scrollY + target.getBoundingClientRect().top - inset, behavior: 'auto'});
    }
  }

  function closeCompactDrawer() {
    if (dom.compactTocDrawer && dom.compactTocToggle) {
      dom.compactTocDrawer.hidden = true;
      dom.compactTocToggle.focus({preventScroll:true});
      dom.compactTocToggle.setAttribute('aria-expanded', 'false');
    }
  }

  function showUpdateToast(message) {
    if (!dom.updateToast || !dom.updateToastText) {
      return;
    }
    dom.updateToastText.textContent = message;
    dom.updateToast.hidden = false;
    if (state.toastTimerId) {
      clearTimeout(state.toastTimerId);
    }
    state.toastTimerId = setTimeout(function () {
      dom.updateToast.hidden = true;
      state.toastTimerId = null;
    }, TOAST_DURATION_MS);
  }

  function scheduleNextPoll() {
    if (state.pollTimerId) {
      clearTimeout(state.pollTimerId);
    }
    state.pollTimerId = setTimeout(function () {
      fetchBoard({ isManual: false });
    }, POLL_INTERVAL_MS);
  }

  async function fetchBoard(options) {
    var opts = options || {};
    if (localProject || state.isFetching) {
      return;
    }
    state.isFetching = true;
    document.getElementById('project-open').disabled = true;
    updateSyncStatusUI();

    var controller =
      typeof AbortController === 'function' ? new AbortController() : null;
    var timeoutId = controller
      ? setTimeout(function () {
          controller.abort();
        }, FETCH_TIMEOUT_MS)
      : null;

    try {
      var fetchInit = {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' }
      };
      if (controller) {
        fetchInit.signal = controller.signal;
      }

      var response = await fetch(API_URL, fetchInit);
      if (!response.ok) {
        throw new Error('HTTP ' + response.status + ' ' + (response.statusText || ''));
      }

      var rawText = await response.text();
      var parsedJson;
      try {
        parsedJson = JSON.parse(rawText);
      } catch (_parseErr) {
        throw new Error('接口返回的 JSON 解析失败');
      }

      var normalized = normalizeBoardPayload(parsedJson);
      var stats = computeBoardStats(normalized);
      var now = new Date();
      var wasFirstLoad = state.board === null;
      var hadChanged = rawText !== state.rawFingerprint;

      state.lastCheckedAt = now;
      state.lastSuccessAt = now;
      state.consecutiveFailures = 0;
      state.lastError = '';
      state.isStale = false;

      if (hadChanged || wasFirstLoad) {
        var anchor = wasFirstLoad ? null : captureReadingAnchor();
        state.board = normalized;
        state.stats = stats;
        state.rawFingerprint = rawText;

        renderInitialStatePanel('hidden');
        renderOverview(state.board, state.stats);
        applyFiltersAndRender();

        if (!wasFirstLoad) {
          restoreReadingAnchor(anchor);
          showUpdateToast(
            '已同步最新看板数据（' +
              (normalized.revision || formatTime(now)) +
              '）'
          );
        }
      } else if (opts.isManual) {
        showUpdateToast('当前已是最新数据');
      }
    } catch (err) {
      var msg =
        err && err.name === 'AbortError'
          ? '请求 /api/board 超时'
          : err && err.message
            ? err.message
            : '请求异常';
      state.lastCheckedAt = new Date();
      state.consecutiveFailures += 1;
      state.lastError = msg;

      if (state.board) {
        state.isStale = true;
      } else {
        renderInitialStatePanel('error', msg);
      }
    } finally {
      if (timeoutId) {
        clearTimeout(timeoutId);
      }
      state.isFetching = false;
      document.getElementById('project-open').disabled = false;
      updateSyncStatusUI();
      scheduleNextPoll();
    }
  }

  function bindEvents() {
    if (dom.refreshBtn) {
      dom.refreshBtn.addEventListener('click', function () {
        fetchBoard({ isManual: true });
      });
    }
    if (dom.staleRetryBtn) {
      dom.staleRetryBtn.addEventListener('click', function () {
        fetchBoard({ isManual: true });
      });
    }
    if (dom.stateRetryBtn) {
      dom.stateRetryBtn.addEventListener('click', function () {
        renderInitialStatePanel('loading');
        fetchBoard({ isManual: true });
      });
    }

    if (dom.toggleSectionDistBtn) {
      dom.toggleSectionDistBtn.addEventListener('click', function () {
        state.sectionDistExpanded = !state.sectionDistExpanded;
        if (state.board && state.stats) {
          renderDistributionCharts(state.board, state.stats);
        }
      });
    }

    if (dom.searchInput) {
      dom.searchInput.addEventListener('input', function () {
        state.searchQuery = dom.searchInput.value;
        applyFiltersAndRender();
      });
    }

    if (dom.searchClearBtn) {
      dom.searchClearBtn.addEventListener('click', function () {
        state.searchQuery = '';
        dom.searchInput.value = '';
        applyFiltersAndRender();
        dom.searchInput.focus();
      });
    }

    if (dom.clearAllFiltersBtn) {
      dom.clearAllFiltersBtn.addEventListener('click', clearAllFilters);
    }

    if (dom.emptyClearBtn) {
      dom.emptyClearBtn.addEventListener('click', clearAllFilters);
    }

    if (dom.compactTocToggle && dom.compactTocDrawer) {
      dom.compactTocToggle.addEventListener('click', function () {
        var nextHidden = !dom.compactTocDrawer.hidden;
        dom.compactTocDrawer.hidden = nextHidden;
        dom.compactTocToggle.setAttribute(
          'aria-expanded',
          nextHidden ? 'false' : 'true'
        );
        if (!nextHidden) dom.compactTocDrawer.querySelector('a')?.focus({preventScroll:true});
      });
    }

    document.addEventListener('keydown', function (ev) {
      if (ev.key === '/' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
        var active = document.activeElement;
        var tag = active ? active.tagName : '';
        if (
          tag !== 'INPUT' &&
          tag !== 'TEXTAREA' &&
          dom.searchInput &&
          !dom.filterBar.hidden
        ) {
          ev.preventDefault();
          dom.searchInput.focus();
        }
      } else if (ev.key === 'Escape') {
        if (dom.compactTocDrawer && !dom.compactTocDrawer.hidden) {
          closeCompactDrawer();
          return;
        }
        if (
          document.activeElement === dom.searchInput &&
          dom.searchInput.value
        ) {
          state.searchQuery = '';
          dom.searchInput.value = '';
          applyFiltersAndRender();
          return;
        }
        if (state.selectedStatuses.size > 0 || state.searchQuery.length > 0) {
          clearAllFilters();
        }
      }
    });

    window.addEventListener('scroll', function () {
      if (state.scrollRafPending) {
        return;
      }
      state.scrollRafPending = true;
      var schedule =
        typeof window.requestAnimationFrame === 'function'
          ? window.requestAnimationFrame
          : function (fn) {
              return setTimeout(fn, 16);
            };
      schedule(function () {
        state.scrollRafPending = false;
        updateActiveSectionFromScroll();
      });
    });

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        state.hiddenSince = Date.now();
      } else if (
        state.hiddenSince &&
        Date.now() - state.hiddenSince >= POLL_INTERVAL_MS
      ) {
        state.hiddenSince = null;
        fetchBoard({ isManual: false });
      } else {
        state.hiddenSince = null;
      }
    });

    window.addEventListener('online', function () {
      fetchBoard({ isManual: false });
    });
  }

  async function openProject(event) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = '';
    const error = document.getElementById('project-error');
    try {
      if (file.size > 2 * 1024 * 1024) throw Error('文件超过 2 MB');
      const board = normalizeBoardPayload(parse(await file.text()));
      if (state.isFetching) throw Error('正在刷新，请重试');
      clearTimeout(state.pollTimerId);
      localProject = board;
      state.board = board;
      state.stats = computeBoardStats(board);
      state.selectedStatuses.clear();
      state.searchQuery = dom.searchInput.value = '';
      state.activeSectionNumber = 0;
      dom.body.classList.remove('is-stale');
      dom.staleBanner.hidden = dom.refreshBtn.hidden = true;
      dom.syncIndicator.dataset.state = 'local';
      dom.syncIndicatorText.textContent = '本地快照 · 刷新返回默认项目';
      dom.sidebarSyncText.textContent = '本地快照 · 重新打开可更新';
      dom.sidebarSyncBadge.dataset.state = 'local';
      document.querySelectorAll('a[href="/PROGRESS.md"]').forEach(link => link.hidden = true);
      document.getElementById('project-return').hidden = false;
      error.hidden = true;
      renderInitialStatePanel('hidden');
      renderOverview(board,state.stats);
      applyFiltersAndRender();
      window.scrollTo(0,0);
    } catch (err) {
      error.hidden = false;
      error.textContent = '无法打开项目，保留当前看板。' + err.message;
    }
  }

  function init() {
    const picker = document.getElementById('project-file');
    document.getElementById('project-open').onclick = () => picker.click();
    picker.onchange = openProject;
    const more = document.querySelector('.more-actions');
    document.addEventListener('click', event => {
      if (more.open && !more.querySelector('summary').contains(event.target)) more.open = false;
    });
    document.addEventListener('keydown', event => {
      if (more.open && event.key === 'Escape') {
        more.open = false;
        more.querySelector('summary').focus();
        event.stopImmediatePropagation();
      }
    }, true);
    document.getElementById('project-return').onclick = () => location.reload();
    cacheDomRefs();
    bindEvents();
    renderInitialStatePanel('loading');
    fetchBoard({ isManual: false });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
