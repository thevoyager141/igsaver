/**
 * Instagram Saved Manager - Content Script
 * Instagram 저장 페이지에 관리 오버레이를 추가합니다.
 */

(() => {
  // ─── 상태 관리 ───
  const state = {
    isOpen: false,
    items: [],            // 파싱된 미디어 아이템 목록
    collections: [],      // Instagram 컬렉션 목록
    selectedIds: new Set(),
    currentView: 'all',   // 'all' | collection ID
    currentViewName: '전체 저장됨',
    isLoading: false,
    lastSelectedIndex: -1,
    sortBy: 'savedAt',    // 'savedAt' | 'takenAt' | 'username'
    sortDesc: true,
    searchQuery: '',
    // 페이지네이션
    nextMaxId: null,
    hasMore: false,
    isLoadingMore: false,
    // 사용자 정보
    currentUser: null,
    // 로딩 설정 (chrome.storage에서 로드)
    loadBatchSize: 100, // 기본값: 일반 사용자
    // 컬렉션 멤버십 (mediaId -> [collectionId, ...])
    collectionMembership: {},
    // 필터 옵션
    showUncategorizedOnly: false,
    // 테마
    isDarkMode: true,
  };

  // 로딩 프리셋 정의
  const LOAD_PRESETS = {
    24:   { label: '가볍게 (24개)',    desc: '인스타 1페이지 분량. 빠른 확인용' },
    100:  { label: '일반 (100개)',      desc: '일상적 사용자에게 적합 (기본값)' },
    500:  { label: '대량 (500개)',      desc: '저장 항목이 많은 사용자' },
    1000: { label: '최대 (1,000개)',    desc: '저장 항목이 매우 많은 파워 유저' },
  };

  // chrome.storage에서 설정값 로드
  async function loadSettings() {
    return new Promise((resolve) => {
      chrome.storage.local.get({ loadBatchSize: 100, isDarkMode: true }, (result) => {
        state.loadBatchSize = result.loadBatchSize;
        state.isDarkMode = result.isDarkMode;
        resolve();
      });
    });
  }

  // chrome.storage에 설정값 저장
  async function saveSettings(batchSize) {
    state.loadBatchSize = batchSize;
    return new Promise((resolve) => {
      chrome.storage.local.set({ loadBatchSize: batchSize }, resolve);
    });
  }

  // 테마 설정 저장
  async function saveTheme(isDark) {
    state.isDarkMode = isDark;
    return new Promise((resolve) => {
      chrome.storage.local.set({ isDarkMode: isDark }, resolve);
    });
  }

  // 테마 적용
  function applyTheme() {
    const overlay = document.getElementById('ism-overlay');
    if (overlay) {
      if (state.isDarkMode) {
        overlay.classList.remove('ism-light-mode');
        overlay.classList.add('ism-dark-mode');
      } else {
        overlay.classList.remove('ism-dark-mode');
        overlay.classList.add('ism-light-mode');
      }
    }
  }

  // ─── 초기화 ───

  function init() {
    if (!window.location.hostname.includes('instagram.com')) return;
    injectFloatingButton();
    addKeyboardShortcuts();
  }

  // 플로팅 버튼 삽입
  function injectFloatingButton() {
    if (document.getElementById('ism-fab')) return;

    const fab = document.createElement('button');
    fab.id = 'ism-fab';
    fab.innerHTML = `
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
      </svg>
    `;
    fab.title = 'Instagram Saved Manager 열기 (Alt+S)';
    fab.addEventListener('click', toggleOverlay);
    document.body.appendChild(fab);
  }

  // 키보드 단축키
  function addKeyboardShortcuts() {
    document.addEventListener('keydown', (e) => {
      // Alt+S: 오버레이 토글
      if (e.altKey && e.key === 's') {
        e.preventDefault();
        toggleOverlay();
      }
      // 오버레이가 열려있을 때만
      if (!state.isOpen) return;

      // Escape: 닫기
      if (e.key === 'Escape') {
        closeOverlay();
      }
      // Ctrl/Cmd+A: 전체 선택
      if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
        const overlay = document.getElementById('ism-overlay');
        if (overlay) {
          e.preventDefault();
          selectAll();
        }
      }
      // Delete: 선택 항목 저장 해제
      if (e.key === 'Delete' && state.selectedIds.size > 0) {
        e.preventDefault();
        handleBulkUnsave();
      }
    });
  }

  // ─── 오버레이 관리 ───

  function toggleOverlay() {
    if (state.isOpen) {
      closeOverlay();
    } else {
      openOverlay();
    }
  }

  async function openOverlay() {
    state.isOpen = true;
    await loadSettings();
    renderOverlay();
    document.body.style.overflow = 'hidden';
    await loadData();
  }

  function closeOverlay() {
    state.isOpen = false;
    const overlay = document.getElementById('ism-overlay');
    if (overlay) {
      overlay.classList.add('ism-closing');
      setTimeout(() => overlay.remove(), 300);
    }
    document.body.style.overflow = '';
  }

  // ─── 컬렉션 멤버십 빌드 ───

  async function buildCollectionMembership() {
    state.collectionMembership = {};
    const total = state.collections.length;
    if (total === 0) return;

    for (let i = 0; i < total; i++) {
      const collection = state.collections[i];
      updateLoadingProgress(`컬렉션 분석 중... (${i + 1}/${total})`);
      try {
        // 페이지네이션으로 모든 컬렉션 아이템 수집
        let maxId = null;
        let hasMore = true;
        while (hasMore) {
          const data = await InstaAPI.getCollectionPosts(collection.collection_id, maxId);
          const items = data.items || [];
          for (const item of items) {
            // 저장된 포스트의 media 구조에 맞게 ID를 String으로 통일
            const media = item.media || item;
            const mediaId = String(media.pk || media.id || '');
            if (!mediaId) continue;
            if (!state.collectionMembership[mediaId]) {
              state.collectionMembership[mediaId] = [];
            }
            if (!state.collectionMembership[mediaId].includes(collection.collection_id)) {
              state.collectionMembership[mediaId].push(collection.collection_id);
            }
          }
          hasMore = data.more_available && items.length > 0;
          maxId = hasMore ? data.next_max_id : null;
          if (hasMore) await new Promise(resolve => setTimeout(resolve, 400));
        }
      } catch (e) {
        console.warn(`컬렉션 "${collection.collection_name}" 멤버십 확인 실패:`, e);
      }
    }
  }

  // ─── 데이터 로드 (페이지 단위) ───

  async function loadData() {
    state.isLoading = true;
    state.items = [];
    state.nextMaxId = null;
    state.hasMore = false;
    renderLoadingState();

    try {
      // 순차적으로 로드 (동시 요청으로 인한 세션 문제 방지)
      updateLoadingProgress('사용자 정보 확인 중...');
      const userInfo = await InstaAPI.getCurrentUser();
      state.currentUser = userInfo;

      updateLoadingProgress('컬렉션 목록 로드 중...');
      const collections = await InstaAPI.getCollections();
      state.collections = collections;

      // 컬렉션 멤버십 구축
      await buildCollectionMembership();

      const batch = await InstaAPI.getSavedPostsBatch(state.loadBatchSize, null, (count) => {
        updateLoadingProgress(`게시물 로드 중... (${count}개)`);
      });

      state.items = batch.items.map(item => InstaAPI.parseMediaItem(item));
      state.hasMore = batch.hasMore;
      state.nextMaxId = batch.nextMaxId;
      state.isLoading = false;

      renderSidebar();
      renderGrid();
      updateStatusBar();
      setupInfiniteScroll();
    } catch (err) {
      console.error('Instagram Saved Manager 오류:', err);
      state.isLoading = false;
      // 세션 오류인 경우 명확한 안내
      if (err.isSessionError) {
        renderError(err.message, true);
      } else {
        renderError('데이터를 불러오는 중 오류가 발생했습니다.\n' + err.message, true);
      }
    }
  }

  async function loadCollectionItems(collectionId, collectionName) {
    state.currentView = collectionId;
    state.currentViewName = collectionName;
    state.selectedIds.clear();
    state.items = [];
    state.nextMaxId = null;
    state.hasMore = false;
    state.isLoading = true;
    renderGrid();

    try {
      const batch = await InstaAPI.getCollectionPostsBatch(
        collectionId, state.loadBatchSize, null,
        (count) => updateLoadingProgress(`컬렉션 로드 중... (${count}개)`)
      );
      state.items = batch.items.map(item => InstaAPI.parseMediaItem(item));
      state.hasMore = batch.hasMore;
      state.nextMaxId = batch.nextMaxId;
      state.isLoading = false;
      renderGrid();
      updateStatusBar();
      setupInfiniteScroll();
    } catch (err) {
      console.error('컬렉션 로드 오류:', err);
      state.isLoading = false;
      if (err.isSessionError) {
        renderError(err.message, true);
      } else {
        renderError('컬렉션을 불러오는 중 오류가 발생했습니다.\n' + err.message, true);
      }
    }
  }

  async function loadAllSaved() {
    state.currentView = 'all';
    state.currentViewName = '전체 저장됨';
    state.selectedIds.clear();
    state.items = [];
    state.nextMaxId = null;
    state.hasMore = false;
    state.isLoading = true;
    renderGrid();

    try {
      const batch = await InstaAPI.getSavedPostsBatch(
        state.loadBatchSize, null,
        (count) => updateLoadingProgress(`게시물 로드 중... (${count}개)`)
      );
      state.items = batch.items.map(item => InstaAPI.parseMediaItem(item));
      state.hasMore = batch.hasMore;
      state.nextMaxId = batch.nextMaxId;
      state.isLoading = false;
      renderGrid();
      updateStatusBar();
      setupInfiniteScroll();
    } catch (err) {
      state.isLoading = false;
      if (err.isSessionError) {
        renderError(err.message, true);
      } else {
        renderError('데이터를 불러오는 중 오류가 발생했습니다.\n' + err.message, true);
      }
    }
  }

  // 다음 배치 로드
  async function loadMore() {
    if (state.isLoadingMore || !state.hasMore || !state.nextMaxId) return;
    state.isLoadingMore = true;
    updateLoadMoreButton();

    try {
      let batch;
      if (state.currentView === 'all') {
        batch = await InstaAPI.getSavedPostsBatch(
          state.loadBatchSize, state.nextMaxId,
          (count) => updateLoadMoreButton(`로드 중... (${count}개)`)
        );
      } else {
        batch = await InstaAPI.getCollectionPostsBatch(
          state.currentView, state.loadBatchSize, state.nextMaxId,
          (count) => updateLoadMoreButton(`로드 중... (${count}개)`)
        );
      }

      const newItems = batch.items.map(item => InstaAPI.parseMediaItem(item));
      state.items.push(...newItems);
      state.hasMore = batch.hasMore;
      state.nextMaxId = batch.nextMaxId;
      state.isLoadingMore = false;

      renderGrid();
      updateStatusBar();
    } catch (err) {
      console.error('추가 로드 오류:', err);
      state.isLoadingMore = false;
      if (err.isSessionError) {
        showToast(err.message, true);
      } else {
        showToast('추가 로드 중 오류가 발생했습니다.', true);
      }
      updateLoadMoreButton();
    }
  }

  // 무한 스크롤 설정
  function setupInfiniteScroll() {
    const container = document.getElementById('ism-grid-container');
    if (!container) return;

    // 기존 리스너 제거 후 재설정
    container.removeEventListener('scroll', handleGridScroll);
    container.addEventListener('scroll', handleGridScroll);
  }

  function handleGridScroll() {
    const container = document.getElementById('ism-grid-container');
    if (!container || !state.hasMore || state.isLoadingMore) return;

    const { scrollTop, scrollHeight, clientHeight } = container;
    // 바닥에서 300px 이내에 도달하면 자동 로드
    if (scrollHeight - scrollTop - clientHeight < 300) {
      loadMore();
    }
  }

  // ─── 선택 관리 ───

  function toggleSelect(id, index, shiftKey) {
    if (shiftKey && state.lastSelectedIndex >= 0) {
      // Shift 클릭: 범위 선택
      const start = Math.min(state.lastSelectedIndex, index);
      const end = Math.max(state.lastSelectedIndex, index);
      const filtered = getFilteredItems();
      for (let i = start; i <= end; i++) {
        state.selectedIds.add(filtered[i].id);
      }
    } else {
      if (state.selectedIds.has(id)) {
        state.selectedIds.delete(id);
      } else {
        state.selectedIds.add(id);
      }
    }
    state.lastSelectedIndex = index;
    updateSelectionUI();
    updateToolbar();
    updateStatusBar();
  }

  function selectAll() {
    const filtered = getFilteredItems();
    if (state.selectedIds.size === filtered.length) {
      state.selectedIds.clear();
    } else {
      filtered.forEach(item => state.selectedIds.add(item.id));
    }
    updateSelectionUI();
    updateToolbar();
    updateStatusBar();
  }

  function clearSelection() {
    state.selectedIds.clear();
    state.lastSelectedIndex = -1;
    updateSelectionUI();
    updateToolbar();
    updateStatusBar();
  }

  // ─── 필터링 & 정렬 ───

  function getFilteredItems() {
    let items = [...state.items];

    // 검색 필터
    if (state.searchQuery) {
      const q = state.searchQuery.toLowerCase();
      items = items.filter(item =>
        item.username.toLowerCase().includes(q) ||
        item.caption.toLowerCase().includes(q)
      );
    }

    // 미분류 항목 필터 (컬렉션에 속하지 않은 항목만)
    if (state.showUncategorizedOnly && state.currentView === 'all') {
      items = items.filter(item => {
        const membershipCount = (state.collectionMembership[String(item.id)] || []).length;
        return membershipCount === 0;
      });
    }

    // 정렬
    items.sort((a, b) => {
      let valA, valB;
      switch (state.sortBy) {
        case 'savedAt':
          valA = a.savedAt?.getTime() || 0;
          valB = b.savedAt?.getTime() || 0;
          break;
        case 'takenAt':
          valA = a.takenAt?.getTime() || 0;
          valB = b.takenAt?.getTime() || 0;
          break;
        case 'username':
          valA = a.username.toLowerCase();
          valB = b.username.toLowerCase();
          return state.sortDesc
            ? valB.localeCompare(valA)
            : valA.localeCompare(valB);
        default:
          valA = 0; valB = 0;
      }
      return state.sortDesc ? valB - valA : valA - valB;
    });

    return items;
  }

  // ─── 일괄 작업 ───

  async function handleBulkMoveToCollection() {
    if (state.selectedIds.size === 0) return;

    const collectionId = await showCollectionPicker();
    if (!collectionId) return;

    const mediaIds = [...state.selectedIds];
    showProgressModal(`${mediaIds.length}개 항목 이동 중...`);

    try {
      await InstaAPI.bulkMoveToCollection(collectionId, mediaIds, (done, total) => {
        updateProgressModal(`이동 중... (${done}/${total})`);
      });
      showToast(`${mediaIds.length}개 항목이 이동되었습니다.`);
      clearSelection();
    } catch (err) {
      showToast('이동 중 오류가 발생했습니다.', true);
    }
    hideProgressModal();
  }

  async function handleBulkUnsave() {
    if (state.selectedIds.size === 0) return;

    const confirmed = await showConfirmDialog(
      `${state.selectedIds.size}개 항목을 저장에서 제거하시겠습니까?`,
      '이 작업은 되돌릴 수 없습니다.'
    );
    if (!confirmed) return;

    const mediaIds = [...state.selectedIds];
    showProgressModal(`${mediaIds.length}개 항목 제거 중...`);

    try {
      await InstaAPI.bulkUnsave(mediaIds, (done, total) => {
        updateProgressModal(`제거 중... (${done}/${total})`);
      });

      // UI에서 제거된 항목 삭제
      state.items = state.items.filter(item => !state.selectedIds.has(item.id));
      clearSelection();
      renderGrid();
      showToast(`${mediaIds.length}개 항목이 제거되었습니다.`);
    } catch (err) {
      showToast('제거 중 오류가 발생했습니다.', true);
    }
    hideProgressModal();
  }

  async function handleBulkRemoveFromCollection() {
    if (state.selectedIds.size === 0 || state.currentView === 'all') return;

    const confirmed = await showConfirmDialog(
      `${state.selectedIds.size}개 항목을 이 컬렉션에서 제거하시겠습니까?`,
      '저장 목록에서는 삭제되지 않습니다.'
    );
    if (!confirmed) return;

    const mediaIds = [...state.selectedIds];
    showProgressModal(`${mediaIds.length}개 항목 제거 중...`);

    try {
      await InstaAPI.bulkRemoveFromCollection(state.currentView, mediaIds, (done, total) => {
        updateProgressModal(`제거 중... (${done}/${total})`);
      });

      state.items = state.items.filter(item => !state.selectedIds.has(item.id));
      clearSelection();
      renderGrid();
      showToast(`${mediaIds.length}개 항목이 컬렉션에서 제거되었습니다.`);
    } catch (err) {
      showToast('제거 중 오류가 발생했습니다.', true);
    }
    hideProgressModal();
  }

  async function handleCreateCollection() {
    const name = await showInputDialog('새 컬렉션 이름', '새 컬렉션');
    if (!name) return;

    try {
      const mediaIds = state.selectedIds.size > 0 ? [...state.selectedIds] : [];
      await InstaAPI.createCollection(name, mediaIds);

      // 컬렉션 목록 새로고침
      state.collections = await InstaAPI.getCollections();
      renderSidebar();

      if (mediaIds.length > 0) {
        showToast(`"${name}" 컬렉션이 생성되고 ${mediaIds.length}개 항목이 추가되었습니다.`);
        clearSelection();
      } else {
        showToast(`"${name}" 컬렉션이 생성되었습니다.`);
      }
    } catch (err) {
      showToast('컬렉션 생성 중 오류가 발생했습니다.', true);
    }
  }

  async function handleRenameCollection(collectionId, currentName) {
    const newName = await showInputDialog('컬렉션 이름 변경', currentName);
    if (!newName || newName === currentName) return;

    try {
      await InstaAPI.renameCollection(collectionId, newName);
      state.collections = await InstaAPI.getCollections();
      renderSidebar();
      if (state.currentView === collectionId) {
        state.currentViewName = newName;
        updateStatusBar();
      }
      showToast('컬렉션 이름이 변경되었습니다.');
    } catch (err) {
      showToast('이름 변경 중 오류가 발생했습니다.', true);
    }
  }

  async function handleDeleteCollection(collectionId, collectionName) {
    const confirmed = await showConfirmDialog(
      `"${collectionName}" 컬렉션을 삭제하시겠습니까?`,
      '컬렉션만 삭제되며, 저장된 게시물은 유지됩니다.'
    );
    if (!confirmed) return;

    try {
      await InstaAPI.deleteCollection(collectionId);
      state.collections = await InstaAPI.getCollections();
      renderSidebar();
      if (state.currentView === collectionId) {
        await loadAllSaved();
      }
      showToast('컬렉션이 삭제되었습니다.');
    } catch (err) {
      showToast('컬렉션 삭제 중 오류가 발생했습니다.', true);
    }
  }

  // ─── 렌더링 ───

  function renderOverlay() {
    let overlay = document.getElementById('ism-overlay');
    if (overlay) overlay.remove();

    overlay = document.createElement('div');
    overlay.id = 'ism-overlay';
    overlay.innerHTML = `
      <div class="ism-container">
        <!-- 사이드바 -->
        <aside class="ism-sidebar" id="ism-sidebar">
          <div class="ism-sidebar-header">
            <h2>저장됨</h2>
            <button class="ism-btn-icon" id="ism-btn-new-collection" title="새 컬렉션">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M12 5v14M5 12h14"/>
              </svg>
            </button>
          </div>
          <nav class="ism-sidebar-nav" id="ism-sidebar-nav">
            <div class="ism-sidebar-loading">로드 중...</div>
          </nav>
        </aside>

        <!-- 메인 영역 -->
        <main class="ism-main">
          <!-- 툴바 -->
          <header class="ism-toolbar" id="ism-toolbar">
            <div class="ism-toolbar-left">
              <button class="ism-btn-icon" id="ism-btn-close" title="닫기 (Esc)">
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M18 6L6 18M6 6l12 12"/>
                </svg>
              </button>
              <h1 class="ism-view-title" id="ism-view-title">전체 저장됨</h1>
              <span class="ism-item-count" id="ism-item-count"></span>
            </div>
            <!-- 중앙: 항상 표시되는 도구 버튼 -->
            <div class="ism-toolbar-center" id="ism-toolbar-tools">
              <button class="ism-tool-btn" id="ism-btn-filter-uncategorized">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z"/>
                </svg>
                <span>미분류만 보기</span>
              </button>
              <div class="ism-tool-divider"></div>
              <button class="ism-tool-btn" id="ism-btn-settings">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
                </svg>
                <span>로드 설정</span>
              </button>
            </div>
            <div class="ism-toolbar-right">
              <div class="ism-search-box">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>
                </svg>
                <input type="text" id="ism-search" placeholder="검색..." />
              </div>
              <select class="ism-sort-select" id="ism-sort">
                <option value="savedAt-desc">저장 날짜 (최신)</option>
                <option value="savedAt-asc">저장 날짜 (오래된)</option>
                <option value="takenAt-desc">게시 날짜 (최신)</option>
                <option value="takenAt-asc">게시 날짜 (오래된)</option>
                <option value="username-asc">계정명 (A-Z)</option>
                <option value="username-desc">계정명 (Z-A)</option>
              </select>
              <button class="ism-btn-icon" id="ism-btn-theme" title="다크/라이트 모드">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
                </svg>
              </button>
            </div>
          </header>

          <!-- 선택 상태 바 (선택 시 표시) -->
          <div class="ism-selection-bar" id="ism-selection-bar" style="display:none">
            <span id="ism-selection-count">0개 선택됨</span>
            <div class="ism-selection-actions">
              <button class="ism-btn" id="ism-btn-select-all" title="전체 선택 (Ctrl+A)">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <polyline points="9 11 12 14 22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>
                </svg>
                <span>전체 선택</span>
              </button>
              <button class="ism-btn ism-btn-primary" id="ism-btn-move" disabled>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
                </svg>
                <span>컬렉션으로 이동</span>
              </button>
              <button class="ism-btn ism-btn-danger" id="ism-btn-unsave" disabled>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                </svg>
                <span>저장 해제</span>
              </button>
              <button class="ism-btn ism-btn-secondary" id="ism-btn-remove-collection" disabled style="display:none">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/>
                </svg>
                <span>컬렉션에서 제거</span>
              </button>
            </div>
            <button class="ism-btn-text" id="ism-btn-clear-selection">선택 해제</button>
          </div>

          <!-- 그리드 영역 -->
          <div class="ism-grid-container" id="ism-grid-container">
            <div class="ism-grid" id="ism-grid"></div>
          </div>

          <!-- 상태 바 -->
          <footer class="ism-statusbar" id="ism-statusbar"></footer>
        </main>
      </div>

      <!-- 미리보기 모달 -->
      <div class="ism-preview-modal" id="ism-preview-modal" style="display:none">
        <div class="ism-preview-backdrop" id="ism-preview-backdrop"></div>
        <div class="ism-preview-content" id="ism-preview-content"></div>
      </div>
    `;

    document.body.appendChild(overlay);
    bindEvents();
  }

  function bindEvents() {
    // 닫기
    document.getElementById('ism-btn-close').addEventListener('click', closeOverlay);

    // 새 컬렉션
    document.getElementById('ism-btn-new-collection').addEventListener('click', handleCreateCollection);

    // 전체 선택
    document.getElementById('ism-btn-select-all').addEventListener('click', selectAll);

    // 일괄 이동
    document.getElementById('ism-btn-move').addEventListener('click', handleBulkMoveToCollection);

    // 일괄 저장 해제
    document.getElementById('ism-btn-unsave').addEventListener('click', handleBulkUnsave);

    // 컬렉션에서 제거
    document.getElementById('ism-btn-remove-collection').addEventListener('click', handleBulkRemoveFromCollection);

    // 선택 해제
    document.getElementById('ism-btn-clear-selection').addEventListener('click', clearSelection);

    // 검색
    document.getElementById('ism-search').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderGrid();
    });

    // 정렬
    document.getElementById('ism-sort').addEventListener('change', (e) => {
      const [field, dir] = e.target.value.split('-');
      state.sortBy = field;
      state.sortDesc = dir === 'desc';
      renderGrid();
    });

    // 미리보기 백드롭 클릭으로 닫기
    document.getElementById('ism-preview-backdrop').addEventListener('click', closePreview);

    // 설정
    document.getElementById('ism-btn-settings').addEventListener('click', handleSettingsDialog);

    // 미분류 필터
    document.getElementById('ism-btn-filter-uncategorized').addEventListener('click', () => {
      if (state.currentView !== 'all') {
        showToast('미분류 필터는 "전체 저장됨" 뷰에서만 사용할 수 있습니다.');
        return;
      }
      state.showUncategorizedOnly = !state.showUncategorizedOnly;
      const btn = document.getElementById('ism-btn-filter-uncategorized');
      btn.classList.toggle('ism-btn-active', state.showUncategorizedOnly);
      renderGrid();
      updateStatusBar();
      if (state.showUncategorizedOnly) {
        showToast('미분류 항목만 표시합니다.');
      } else {
        showToast('전체 항목을 표시합니다.');
      }
    });

    // 테마 토글
    document.getElementById('ism-btn-theme').addEventListener('click', async () => {
      state.isDarkMode = !state.isDarkMode;
      await saveTheme(state.isDarkMode);
      applyTheme();
      showToast(state.isDarkMode ? '다크 모드로 전환했습니다.' : '라이트 모드로 전환했습니다.');
    });

    // 초기 테마 적용
    applyTheme();
  }

  function renderSidebar() {
    const nav = document.getElementById('ism-sidebar-nav');
    if (!nav) return;

    // 사이드바 상단에 계정 정보 표시
    renderUserInfo();

    const isAllActive = state.currentView === 'all';

    let html = `
      <div class="ism-nav-item ${isAllActive ? 'active' : ''}" data-view="all">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
        </svg>
        <span>전체 저장됨</span>
      </div>
      <div class="ism-nav-divider"></div>
      <div class="ism-nav-section-title">컬렉션</div>
    `;

    for (const col of state.collections) {
      // "All Posts" 기본 컬렉션은 제외
      if (col.collection_type === 'ALL_MEDIA_AUTO_COLLECTION') continue;

      const isActive = state.currentView === col.collection_id;
      const coverUrl = col.cover_media?.image_versions2?.candidates?.[0]?.url || '';
      const itemCount = col.collection_media_count || 0;

      html += `
        <div class="ism-nav-item ${isActive ? 'active' : ''}" data-view="${col.collection_id}" data-name="${escapeHtml(col.collection_name)}">
          <div class="ism-nav-thumb" style="background-image:url('${coverUrl}')"></div>
          <div class="ism-nav-info">
            <span class="ism-nav-name">${escapeHtml(col.collection_name)}</span>
            <span class="ism-nav-count">${itemCount}개</span>
          </div>
          <div class="ism-nav-actions">
            <button class="ism-btn-icon-sm ism-nav-rename" data-id="${col.collection_id}" data-name="${escapeHtml(col.collection_name)}" title="이름 변경">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
              </svg>
            </button>
            <button class="ism-btn-icon-sm ism-nav-delete" data-id="${col.collection_id}" data-name="${escapeHtml(col.collection_name)}" title="삭제">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>
              </svg>
            </button>
          </div>
        </div>
      `;
    }

    nav.innerHTML = html;

    // 네비게이션 이벤트 바인딩
    nav.querySelectorAll('.ism-nav-item[data-view]').forEach(el => {
      el.addEventListener('click', (e) => {
        if (e.target.closest('.ism-nav-actions')) return;
        const view = el.dataset.view;
        const name = el.dataset.name || '전체 저장됨';
        if (view === 'all') {
          loadAllSaved();
        } else {
          loadCollectionItems(view, name);
        }
        // 컬렉션에서 제거 버튼 표시/숨기기
        const removeBtn = document.getElementById('ism-btn-remove-collection');
        if (removeBtn) {
          removeBtn.style.display = view === 'all' ? 'none' : 'inline-flex';
        }
      });
    });

    // 이름 변경 버튼
    nav.querySelectorAll('.ism-nav-rename').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleRenameCollection(btn.dataset.id, btn.dataset.name);
      });
    });

    // 삭제 버튼
    nav.querySelectorAll('.ism-nav-delete').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleDeleteCollection(btn.dataset.id, btn.dataset.name);
      });
    });
  }

  // 사이드바 상단에 계정 정보 렌더링
  function renderUserInfo() {
    const header = document.querySelector('.ism-sidebar-header');
    if (!header) return;

    // 기존 유저 패널 제거
    const existing = document.getElementById('ism-user-panel');
    if (existing) existing.remove();

    if (!state.currentUser) return;

    const user = state.currentUser;
    const panel = document.createElement('div');
    panel.id = 'ism-user-panel';
    panel.className = 'ism-user-panel';
    panel.innerHTML = `
      <img src="${user.profile_pic_url || ''}" class="ism-user-avatar" alt="" />
      <div class="ism-user-info">
        <span class="ism-user-name">${escapeHtml(user.full_name || user.username || '')}</span>
        <span class="ism-user-handle">@${escapeHtml(user.username || '')}</span>
      </div>
    `;

    // 사이드바 헤더 바로 다음에 삽입
    header.after(panel);
  }

  function renderGrid() {
    const grid = document.getElementById('ism-grid');
    const title = document.getElementById('ism-view-title');
    if (!grid) return;

    if (title) title.textContent = state.currentViewName;

    if (state.isLoading) {
      grid.innerHTML = `
        <div class="ism-loading">
          <div class="ism-spinner"></div>
          <p id="ism-loading-text">로드 중...</p>
        </div>
      `;
      return;
    }

    const items = getFilteredItems();
    const countEl = document.getElementById('ism-item-count');
    const countText = state.hasMore ? `(${items.length}개+)` : `(${items.length}개)`;
    if (countEl) countEl.textContent = countText;

    if (items.length === 0) {
      grid.innerHTML = `
        <div class="ism-empty">
          <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.3">
            <path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>
          </svg>
          <p>${state.searchQuery ? '검색 결과가 없습니다.' : '저장된 항목이 없습니다.'}</p>
        </div>
      `;
      return;
    }

    let gridHtml = items.map((item, index) => {
      const isSelected = state.selectedIds.has(item.id);
      const collectionIds = state.collectionMembership[String(item.id)] || [];
      const collectionCount = collectionIds.length;
      const isCategorized = collectionCount > 0;

      const typeIcon = item.isVideo
        ? '<div class="ism-type-badge"><svg width="12" height="12" viewBox="0 0 24 24" fill="white"><polygon points="5 3 19 12 5 21 5 3"/></svg></div>'
        : item.isCarousel
          ? `<div class="ism-type-badge"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2"><rect x="2" y="2" width="20" height="20" rx="2"/><rect x="6" y="6" width="20" height="20" rx="2"/></svg></div>`
          : '';

      // 컬렉션 멤버십 뱃지
      const collectionBadge = state.currentView === 'all' && collectionCount > 0
        ? `<div class="ism-collection-badge" title="${collectionCount}개 컬렉션에 포함">
             <svg width="10" height="10" viewBox="0 0 24 24" fill="white" stroke="none">
               <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
             </svg>
             <span>${collectionCount}</span>
           </div>`
        : '';

      return `
        <div class="ism-grid-item ${isSelected ? 'selected' : ''} ${isCategorized && state.currentView === 'all' ? 'categorized' : ''}" data-id="${item.id}" data-index="${index}">
          <div class="ism-grid-thumb" style="background-image:url('${item.thumbnailUrl}')">
            <div class="ism-checkbox ${isSelected ? 'checked' : ''}" data-id="${item.id}" data-index="${index}">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="3">
                <polyline points="20 6 9 17 4 12"/>
              </svg>
            </div>
            ${typeIcon}
            ${collectionBadge}
            <div class="ism-grid-hover-info">
              <span class="ism-grid-username">@${escapeHtml(item.username)}</span>
            </div>
          </div>
        </div>
      `;
    }).join('');

    // "더 불러오기" 영역
    if (state.hasMore) {
      const batchLabel = state.loadBatchSize >= 1000 ? '1,000' : state.loadBatchSize;
      gridHtml += `
        <div class="ism-load-more-wrapper" id="ism-load-more-wrapper">
          <button class="ism-btn ism-btn-primary ism-load-more-btn" id="ism-btn-load-more">
            ${state.isLoadingMore
              ? '<div class="ism-spinner-sm"></div> 로드 중...'
              : `다음 ${batchLabel}개 불러오기 (현재 ${items.length}개)`}
          </button>
        </div>
      `;
    }

    grid.innerHTML = gridHtml;

    // "더 불러오기" 버튼 이벤트
    const loadMoreBtn = document.getElementById('ism-btn-load-more');
    if (loadMoreBtn) {
      loadMoreBtn.addEventListener('click', loadMore);
    }

    // 그리드 아이템 이벤트
    grid.querySelectorAll('.ism-checkbox').forEach(cb => {
      cb.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = cb.dataset.id;
        const index = parseInt(cb.dataset.index);
        toggleSelect(id, index, e.shiftKey);
      });
    });

    grid.querySelectorAll('.ism-grid-item').forEach(el => {
      // 더블클릭으로 미리보기
      el.addEventListener('dblclick', (e) => {
        if (e.target.closest('.ism-checkbox')) return;
        const index = parseInt(el.dataset.index);
        const items = getFilteredItems();
        showPreview(items[index]);
      });

      // 단일 클릭으로 선택 (이미지 아무 곳이나 클릭해도 선택)
      el.addEventListener('click', (e) => {
        if (e.target.closest('.ism-checkbox')) return;
        const id = el.dataset.id;
        const index = parseInt(el.dataset.index);
        toggleSelect(id, index, e.shiftKey);
      });
    });
  }

  // "더 불러오기" 버튼 상태 업데이트 (전체 재렌더 없이)
  function updateLoadMoreButton(progressText) {
    const btn = document.getElementById('ism-btn-load-more');
    if (!btn) return;
    if (state.isLoadingMore) {
      const text = progressText || '로드 중...';
      btn.innerHTML = `<div class="ism-spinner-sm"></div> ${text}`;
      btn.disabled = true;
    } else {
      const batchLabel = state.loadBatchSize >= 1000 ? '1,000' : state.loadBatchSize;
      btn.innerHTML = `다음 ${batchLabel}개 불러오기 (현재 ${state.items.length}개)`;
      btn.disabled = false;
    }
  }

  function renderLoadingState() {
    const grid = document.getElementById('ism-grid');
    if (grid) {
      grid.innerHTML = `
        <div class="ism-loading">
          <div class="ism-spinner"></div>
          <p id="ism-loading-text">데이터 로드 중...</p>
        </div>
      `;
    }
  }

  function renderError(message, showRetry = false) {
    const grid = document.getElementById('ism-grid');
    if (grid) {
      const retryButton = showRetry
        ? `<button class="ism-btn ism-btn-primary" id="ism-error-retry">다시 시도</button>`
        : '';

      grid.innerHTML = `
        <div class="ism-empty ism-error">
          <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="#ff4444" stroke-width="1.5">
            <circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/>
          </svg>
          <p style="white-space: pre-line;">${message}</p>
          ${retryButton}
        </div>
      `;

      // 다시 시도 버튼 이벤트
      if (showRetry) {
        const retryBtn = document.getElementById('ism-error-retry');
        if (retryBtn) {
          retryBtn.addEventListener('click', () => {
            if (state.currentView === 'all') {
              loadData();
            } else {
              loadCollectionItems(state.currentView, state.currentViewName);
            }
          });
        }
      }
    }
  }

  function updateLoadingProgress(text) {
    const el = document.getElementById('ism-loading-text');
    if (el) el.textContent = text;
  }

  function updateSelectionUI() {
    document.querySelectorAll('.ism-grid-item').forEach(el => {
      const id = el.dataset.id;
      const isSelected = state.selectedIds.has(id);
      el.classList.toggle('selected', isSelected);
      const cb = el.querySelector('.ism-checkbox');
      if (cb) cb.classList.toggle('checked', isSelected);
    });

    const bar = document.getElementById('ism-selection-bar');
    const count = document.getElementById('ism-selection-count');
    if (bar) bar.style.display = state.selectedIds.size > 0 ? 'flex' : 'none';
    if (count) count.textContent = `${state.selectedIds.size}개 선택됨`;
  }

  function updateToolbar() {
    const hasSelection = state.selectedIds.size > 0;
    const moveBtn = document.getElementById('ism-btn-move');
    const unsaveBtn = document.getElementById('ism-btn-unsave');
    const removeBtn = document.getElementById('ism-btn-remove-collection');

    if (moveBtn) moveBtn.disabled = !hasSelection;
    if (unsaveBtn) unsaveBtn.disabled = !hasSelection;
    if (removeBtn) removeBtn.disabled = !hasSelection;
  }

  function updateStatusBar() {
    const bar = document.getElementById('ism-statusbar');
    if (!bar) return;
    const total = getFilteredItems().length;
    const selected = state.selectedIds.size;
    const userName = state.currentUser ? `@${state.currentUser.username}` : '';
    const moreText = state.hasMore ? '+' : '';
    const parts = [];
    if (userName) parts.push(userName);
    parts.push(`${state.currentViewName} · ${total}개${moreText} 항목`);
    if (selected > 0) parts.push(`${selected}개 선택됨`);
    bar.textContent = parts.join(' · ');
  }

  // ─── 미리보기 ───

  function showPreview(item) {
    const modal = document.getElementById('ism-preview-modal');
    const content = document.getElementById('ism-preview-content');
    if (!modal || !content) return;

    const dateStr = item.takenAt ? item.takenAt.toLocaleDateString('ko-KR', {
      year: 'numeric', month: 'long', day: 'numeric'
    }) : '';

    content.innerHTML = `
      <button class="ism-preview-close" id="ism-preview-close-btn">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="white" stroke-width="2">
          <path d="M18 6L6 18M6 6l12 12"/>
        </svg>
      </button>
      <div class="ism-preview-image">
        <img src="${item.fullUrl}" alt="" loading="lazy" />
      </div>
      <div class="ism-preview-info">
        <div class="ism-preview-user">
          <img src="${item.profilePicUrl}" class="ism-preview-avatar" alt="" />
          <div>
            <strong>@${escapeHtml(item.username)}</strong>
            <span class="ism-preview-date">${dateStr}</span>
          </div>
        </div>
        ${item.caption ? `<p class="ism-preview-caption">${escapeHtml(item.caption).substring(0, 300)}${item.caption.length > 300 ? '...' : ''}</p>` : ''}
        <div class="ism-preview-stats">
          <span>♥ ${formatNumber(item.likeCount)}</span>
          <span>💬 ${formatNumber(item.commentCount)}</span>
        </div>
        <a href="${item.permalink}" target="_blank" class="ism-btn ism-btn-secondary ism-preview-link">
          Instagram에서 보기
        </a>
      </div>
    `;

    modal.style.display = 'flex';
    document.getElementById('ism-preview-close-btn').addEventListener('click', closePreview);
  }

  function closePreview() {
    const modal = document.getElementById('ism-preview-modal');
    if (modal) modal.style.display = 'none';
  }

  // ─── 다이얼로그 ───

  function showConfirmDialog(title, message) {
    return new Promise((resolve) => {
      const dialog = document.createElement('div');
      dialog.className = 'ism-dialog-overlay';
      dialog.innerHTML = `
        <div class="ism-dialog">
          <h3>${escapeHtml(title)}</h3>
          <p>${escapeHtml(message)}</p>
          <div class="ism-dialog-actions">
            <button class="ism-btn ism-btn-secondary" id="ism-dialog-cancel">취소</button>
            <button class="ism-btn ism-btn-danger" id="ism-dialog-confirm">확인</button>
          </div>
        </div>
      `;
      (document.getElementById('ism-overlay') || document.body).appendChild(dialog);

      dialog.querySelector('#ism-dialog-cancel').addEventListener('click', () => {
        dialog.remove();
        resolve(false);
      });
      dialog.querySelector('#ism-dialog-confirm').addEventListener('click', () => {
        dialog.remove();
        resolve(true);
      });
    });
  }

  function showInputDialog(title, defaultValue = '') {
    return new Promise((resolve) => {
      const dialog = document.createElement('div');
      dialog.className = 'ism-dialog-overlay';
      dialog.innerHTML = `
        <div class="ism-dialog">
          <h3>${escapeHtml(title)}</h3>
          <input type="text" class="ism-dialog-input" id="ism-dialog-input" value="${escapeHtml(defaultValue)}" autofocus />
          <div class="ism-dialog-actions">
            <button class="ism-btn ism-btn-secondary" id="ism-dialog-cancel">취소</button>
            <button class="ism-btn ism-btn-primary" id="ism-dialog-confirm">확인</button>
          </div>
        </div>
      `;
      (document.getElementById('ism-overlay') || document.body).appendChild(dialog);

      const input = dialog.querySelector('#ism-dialog-input');
      input.focus();
      input.select();

      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          dialog.remove();
          resolve(input.value.trim() || null);
        }
        if (e.key === 'Escape') {
          dialog.remove();
          resolve(null);
        }
      });

      dialog.querySelector('#ism-dialog-cancel').addEventListener('click', () => {
        dialog.remove();
        resolve(null);
      });
      dialog.querySelector('#ism-dialog-confirm').addEventListener('click', () => {
        dialog.remove();
        resolve(input.value.trim() || null);
      });
    });
  }

  function showCollectionPicker() {
    return new Promise((resolve) => {
      const dialog = document.createElement('div');
      dialog.className = 'ism-dialog-overlay';

      const collectionItems = state.collections
        .filter(c => c.collection_type !== 'ALL_MEDIA_AUTO_COLLECTION')
        .map(c => `
          <div class="ism-picker-item" data-id="${c.collection_id}">
            <div class="ism-picker-thumb" style="background-image:url('${c.cover_media?.image_versions2?.candidates?.[0]?.url || ''}')"></div>
            <span>${escapeHtml(c.collection_name)}</span>
            <span class="ism-picker-count">${c.collection_media_count || 0}개</span>
          </div>
        `).join('');

      dialog.innerHTML = `
        <div class="ism-dialog ism-dialog-picker">
          <h3>컬렉션 선택</h3>
          <div class="ism-picker-list">
            ${collectionItems || '<p class="ism-picker-empty">컬렉션이 없습니다. 새 컬렉션을 먼저 만들어주세요.</p>'}
          </div>
          <div class="ism-dialog-actions">
            <button class="ism-btn ism-btn-secondary" id="ism-dialog-new-collection">+ 새 컬렉션</button>
            <button class="ism-btn ism-btn-secondary" id="ism-dialog-cancel">취소</button>
          </div>
        </div>
      `;
      (document.getElementById('ism-overlay') || document.body).appendChild(dialog);

      dialog.querySelectorAll('.ism-picker-item').forEach(el => {
        el.addEventListener('click', () => {
          dialog.remove();
          resolve(el.dataset.id);
        });
      });

      dialog.querySelector('#ism-dialog-cancel').addEventListener('click', () => {
        dialog.remove();
        resolve(null);
      });

      dialog.querySelector('#ism-dialog-new-collection').addEventListener('click', async () => {
        dialog.remove();
        const name = await showInputDialog('새 컬렉션 이름', '새 컬렉션');
        if (!name) { resolve(null); return; }
        try {
          const result = await InstaAPI.createCollection(name);
          state.collections = await InstaAPI.getCollections();
          renderSidebar();
          resolve(result.collection_id);
        } catch (err) {
          showToast('컬렉션 생성 중 오류가 발생했습니다.', true);
          resolve(null);
        }
      });
    });
  }

  // ─── 설정 다이얼로그 ───

  async function handleSettingsDialog() {
    const currentSize = state.loadBatchSize;
    const isCustom = !LOAD_PRESETS[currentSize];

    const dialog = document.createElement('div');
    dialog.className = 'ism-dialog-overlay';

    const presetHtml = Object.entries(LOAD_PRESETS).map(([value, info]) => {
      const checked = !isCustom && parseInt(value) === currentSize ? 'checked' : '';
      return `
        <label class="ism-settings-option ${checked ? 'ism-settings-active' : ''}" data-value="${value}">
          <input type="radio" name="ism-batch-size" value="${value}" ${checked} />
          <div class="ism-settings-option-content">
            <span class="ism-settings-option-label">${info.label}</span>
            <span class="ism-settings-option-desc">${info.desc}</span>
          </div>
        </label>
      `;
    }).join('');

    // 직접 입력 옵션
    const customChecked = isCustom ? 'checked' : '';
    const customHtml = `
      <label class="ism-settings-option ${isCustom ? 'ism-settings-active' : ''}" data-value="custom" id="ism-settings-custom-label">
        <input type="radio" name="ism-batch-size" value="custom" ${customChecked} />
        <div class="ism-settings-option-content">
          <span class="ism-settings-option-label">직접 입력</span>
          <div class="ism-settings-custom-input" style="display:${isCustom ? 'flex' : 'none'}">
            <input type="number" id="ism-custom-count" min="1" max="10000" step="1"
              value="${isCustom ? currentSize : ''}" placeholder="예: 200, 2000..."
              style="width:120px; padding:4px 8px; border:1px solid #555; border-radius:4px; background:#2a2a2a; color:#f5f5f5; font-size:13px;" />
            <span class="ism-settings-option-desc" style="margin-left:6px;">1~10,000</span>
          </div>
        </div>
      </label>
    `;

    dialog.innerHTML = `
      <div class="ism-dialog ism-dialog-settings">
        <h3>로딩 설정</h3>
        <p>한 번에 불러올 게시물 수를 설정합니다. 저장 항목이 많을수록 큰 값을 선택하세요.</p>
        <div class="ism-settings-options">
          ${presetHtml}
          ${customHtml}
        </div>
        <div class="ism-dialog-actions">
          <button class="ism-btn ism-btn-secondary" id="ism-settings-cancel">취소</button>
          <button class="ism-btn ism-btn-primary" id="ism-settings-save">저장</button>
        </div>
      </div>
    `;
    (document.getElementById('ism-overlay') || document.body).appendChild(dialog);

    const customInput = dialog.querySelector('#ism-custom-count');
    const customInputWrapper = dialog.querySelector('.ism-settings-custom-input');

    // 라디오 버튼 선택 시 활성화 스타일
    dialog.querySelectorAll('.ism-settings-option').forEach(label => {
      label.addEventListener('click', () => {
        dialog.querySelectorAll('.ism-settings-option').forEach(l => l.classList.remove('ism-settings-active'));
        label.classList.add('ism-settings-active');
        // 직접 입력 필드 표시/숨기기
        if (label.dataset.value === 'custom') {
          customInputWrapper.style.display = 'flex';
          customInput.focus();
        } else {
          customInputWrapper.style.display = 'none';
        }
      });
    });

    // 직접 입력 필드 클릭 시 이벤트 전파 방지 (라벨 재클릭 방지)
    customInput.addEventListener('click', (e) => e.stopPropagation());

    dialog.querySelector('#ism-settings-cancel').addEventListener('click', () => {
      dialog.remove();
    });

    dialog.querySelector('#ism-settings-save').addEventListener('click', async () => {
      const selected = dialog.querySelector('input[name="ism-batch-size"]:checked');
      if (!selected) { dialog.remove(); return; }

      let newSize;
      if (selected.value === 'custom') {
        newSize = parseInt(customInput.value);
        if (!newSize || newSize < 1 || newSize > 10000) {
          showToast('1~10,000 사이의 숫자를 입력해주세요.', true);
          customInput.focus();
          return;
        }
      } else {
        newSize = parseInt(selected.value);
      }

      await saveSettings(newSize);
      dialog.remove();
      const label = LOAD_PRESETS[newSize] ? LOAD_PRESETS[newSize].label : `직접 입력 (${newSize.toLocaleString()}개)`;
      showToast(`로딩 단위가 ${label}(으)로 변경되었습니다.`);
      // 현재 뷰를 새 설정으로 다시 로드
      if (state.currentView === 'all') {
        loadAllSaved();
      } else {
        loadCollectionItems(state.currentView, state.currentViewName);
      }
    });
  }

  // ─── 프로그레스 & 토스트 ───

  function showProgressModal(text) {
    let modal = document.getElementById('ism-progress-modal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'ism-progress-modal';
      modal.className = 'ism-dialog-overlay';
      document.body.appendChild(modal);
    }
    modal.innerHTML = `
      <div class="ism-dialog ism-dialog-progress">
        <div class="ism-spinner"></div>
        <p id="ism-progress-text">${escapeHtml(text)}</p>
      </div>
    `;
    modal.style.display = 'flex';
  }

  function updateProgressModal(text) {
    const el = document.getElementById('ism-progress-text');
    if (el) el.textContent = text;
  }

  function hideProgressModal() {
    const modal = document.getElementById('ism-progress-modal');
    if (modal) modal.remove();
  }

  function showToast(message, isError = false) {
    const existing = document.querySelectorAll('.ism-toast');
    existing.forEach(t => t.remove());

    const toast = document.createElement('div');
    toast.className = `ism-toast ${isError ? 'ism-toast-error' : 'ism-toast-success'}`;
    toast.textContent = message;
    document.body.appendChild(toast);

    setTimeout(() => toast.classList.add('ism-toast-visible'), 10);
    setTimeout(() => {
      toast.classList.remove('ism-toast-visible');
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }

  // ─── 유틸리티 ───

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  function formatNumber(num) {
    if (num >= 1000000) return (num / 1000000).toFixed(1) + 'M';
    if (num >= 1000) return (num / 1000).toFixed(1) + 'K';
    return num.toString();
  }

  // ─── 팝업 메시지 수신 ───
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'toggleOverlay') {
      toggleOverlay();
    }
  });

  // ─── 시작 ───
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
