/**
 * Instagram Saved Manager - API Module
 * Instagram 내부 REST API를 활용하여 저장 항목과 컬렉션을 관리합니다.
 */

const InstaAPI = (() => {
  const APP_ID = '936619743392459';

  // CSRF 토큰 추출 (여러 방법으로 시도)
  function getCSRFToken() {
    // 방법 1: 쿠키에서 추출 (가장 일반적)
    const cookieMatch = document.cookie.match(/csrftoken=([^;]+)/);
    if (cookieMatch) return cookieMatch[1];

    // 방법 2: Instagram 공유 데이터 객체 (구 버전)
    try {
      if (window._sharedData?.config?.csrf_token) {
        return window._sharedData.config.csrf_token;
      }
    } catch (e) { /* ignore */ }

    // 방법 3: Instagram 초기 데이터 (신 버전)
    try {
      if (window.__initialData?.data?.config?.csrf_token) {
        return window.__initialData.data.config.csrf_token;
      }
    } catch (e) { /* ignore */ }

    // 방법 4: 메타 태그에서 추출
    try {
      const metaEl = document.querySelector('meta[name="csrf-token"]');
      if (metaEl?.content) return metaEl.content;
    } catch (e) { /* ignore */ }

    // 방법 5: 페이지 내 JSON 스크립트 태그 탐색
    try {
      const scripts = document.querySelectorAll('script[type="application/json"]');
      for (const script of scripts) {
        try {
          const data = JSON.parse(script.textContent);
          const token = data?.config?.csrf_token || data?.csrf_token;
          if (token) return token;
        } catch (e) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }

    return null;
  }

  // 공통 헤더 생성
  // isWrite=true이면 CSRF 토큰이 반드시 필요 (POST 요청), false이면 없어도 동작
  function getHeaders(isWrite = false) {
    const token = getCSRFToken();
    if (isWrite && !token) {
      throw new SessionError(
        'CSRF 토큰을 찾을 수 없습니다.\nInstagram 페이지를 새로고침한 후 다시 시도해주세요.'
      );
    }
    const headers = {
      'X-IG-App-ID': APP_ID,
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/x-www-form-urlencoded',
    };
    if (token) headers['X-CSRFToken'] = token;
    return headers;
  }

  // 세션 오류 (로그인 필요)
  class SessionError extends Error {
    constructor(message) {
      super(message);
      this.name = 'SessionError';
      this.isSessionError = true;
    }
  }

  // API 요청 래퍼 (세션 오류 감지 포함)
  async function apiRequest(url, method = 'GET', body = null) {
    const isWrite = method !== 'GET';
    const options = {
      method,
      headers: getHeaders(isWrite),
      credentials: 'include',
    };
    if (body) {
      options.body = typeof body === 'string' ? body : new URLSearchParams(body).toString();
    }

    let res;
    try {
      res = await fetch(url, options);
    } catch (networkErr) {
      throw new Error('네트워크 오류가 발생했습니다. 인터넷 연결을 확인해주세요.');
    }

    // 세션/인증 오류 감지 → 재시도하지 않고 즉시 중단
    if (res.status === 401 || res.status === 403) {
      throw new SessionError(
        '인증이 만료되었습니다. 이 창을 닫고 Instagram 페이지를 새로고침한 후 다시 시도해주세요.'
      );
    }

    // 리다이렉트 감지 (로그인 페이지로 보내짐)
    if (res.redirected && res.url.includes('/accounts/login')) {
      throw new SessionError(
        '로그인 세션이 만료되었습니다. 이 창을 닫고 Instagram에 다시 로그인해주세요.'
      );
    }

    // 429 Too Many Requests (속도 제한)
    if (res.status === 429) {
      throw new Error('Instagram 요청 한도에 도달했습니다. 잠시 후 다시 시도해주세요.');
    }

    if (!res.ok) {
      throw new Error(`API 오류: ${res.status} ${res.statusText}`);
    }

    // JSON 파싱 실패 감지 (HTML 로그인 페이지가 반환된 경우)
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new SessionError(
        '예상치 못한 응답입니다. Instagram 로그인이 풀렸을 수 있습니다. 페이지를 새로고침해주세요.'
      );
    }

    return res.json();
  }

  // ─── 저장 항목 조회 ───

  // 전체 저장된 게시물 가져오기 (페이지네이션 지원)
  async function getSavedPosts(maxId = null) {
    let url = 'https://www.instagram.com/api/v1/feed/saved/posts/';
    if (maxId) url += `?max_id=${maxId}`;
    return apiRequest(url);
  }

  // 모든 저장 게시물 한번에 가져오기
  async function getAllSavedPosts(onProgress = null) {
    const allItems = [];
    let maxId = null;
    let hasMore = true;

    while (hasMore) {
      const data = await getSavedPosts(maxId);
      const items = data.items || [];
      allItems.push(...items);

      if (onProgress) onProgress(allItems.length);

      hasMore = data.more_available || false;
      if (hasMore && items.length > 0) {
        maxId = data.next_max_id;
      }

      // 속도 제한 방지를 위한 딜레이
      if (hasMore) await sleep(800);
    }
    return allItems;
  }

  // 지정 개수만큼 저장 게시물 배치 로드
  async function getSavedPostsBatch(targetCount, startMaxId = null, onProgress = null) {
    const allItems = [];
    let maxId = startMaxId;
    let hasMore = true;

    while (hasMore && allItems.length < targetCount) {
      const data = await getSavedPosts(maxId);
      const items = data.items || [];
      allItems.push(...items);

      if (onProgress) onProgress(allItems.length);

      hasMore = data.more_available || false;
      if (hasMore && items.length > 0) {
        maxId = data.next_max_id;
      }
      if (hasMore && allItems.length < targetCount) await sleep(500);
    }

    return { items: allItems, nextMaxId: maxId, hasMore };
  }

  // ─── 컬렉션(폴더) 관리 ───

  // 모든 컬렉션 목록 가져오기
  async function getCollections() {
    const data = await apiRequest('https://www.instagram.com/api/v1/collections/list/');
    return data.items || [];
  }

  // 특정 컬렉션의 게시물 가져오기
  async function getCollectionPosts(collectionId, maxId = null) {
    let url = `https://www.instagram.com/api/v1/feed/collection/${collectionId}/posts/`;
    if (maxId) url += `?max_id=${maxId}`;
    return apiRequest(url);
  }

  // 특정 컬렉션의 모든 게시물 가져오기
  async function getAllCollectionPosts(collectionId, onProgress = null) {
    const allItems = [];
    let maxId = null;
    let hasMore = true;

    while (hasMore) {
      const data = await getCollectionPosts(collectionId, maxId);
      const items = data.items || [];
      allItems.push(...items);

      if (onProgress) onProgress(allItems.length);

      hasMore = data.more_available || false;
      if (hasMore && items.length > 0) {
        maxId = data.next_max_id;
      }
      if (hasMore) await sleep(800);
    }
    return allItems;
  }

  // 지정 개수만큼 컬렉션 게시물 배치 로드
  async function getCollectionPostsBatch(collectionId, targetCount, startMaxId = null, onProgress = null) {
    const allItems = [];
    let maxId = startMaxId;
    let hasMore = true;

    while (hasMore && allItems.length < targetCount) {
      const data = await getCollectionPosts(collectionId, maxId);
      const items = data.items || [];
      allItems.push(...items);

      if (onProgress) onProgress(allItems.length);

      hasMore = data.more_available || false;
      if (hasMore && items.length > 0) {
        maxId = data.next_max_id;
      }
      if (hasMore && allItems.length < targetCount) await sleep(500);
    }

    return { items: allItems, nextMaxId: maxId, hasMore };
  }

  // 새 컬렉션(폴더) 생성
  async function createCollection(name, mediaIds = []) {
    const body = { name };
    if (mediaIds.length > 0) {
      body.added_media_ids = JSON.stringify(mediaIds);
    }
    return apiRequest(
      'https://www.instagram.com/api/v1/collections/create/',
      'POST',
      body
    );
  }

  // 컬렉션 이름 변경
  async function renameCollection(collectionId, newName) {
    return apiRequest(
      `https://www.instagram.com/api/v1/collections/${collectionId}/edit/`,
      'POST',
      { name: newName }
    );
  }

  // 컬렉션 삭제
  async function deleteCollection(collectionId) {
    return apiRequest(
      `https://www.instagram.com/api/v1/collections/${collectionId}/delete/`,
      'POST'
    );
  }

  // ─── 항목 관리 ───

  // 컬렉션에 항목 추가
  async function addToCollection(collectionId, mediaIds) {
    return apiRequest(
      `https://www.instagram.com/api/v1/collections/${collectionId}/edit/`,
      'POST',
      { added_media_ids: JSON.stringify(mediaIds) }
    );
  }

  // 컬렉션에서 항목 제거
  async function removeFromCollection(collectionId, mediaIds) {
    return apiRequest(
      `https://www.instagram.com/api/v1/collections/${collectionId}/edit/`,
      'POST',
      { removed_media_ids: JSON.stringify(mediaIds) }
    );
  }

  // 게시물 저장 해제(전체 저장에서 제거)
  async function unsaveMedia(mediaId) {
    return apiRequest(
      `https://www.instagram.com/api/v1/media/${mediaId}/unsave/`,
      'POST'
    );
  }

  // 게시물 저장
  async function saveMedia(mediaId) {
    return apiRequest(
      `https://www.instagram.com/api/v1/media/${mediaId}/save/`,
      'POST'
    );
  }

  // ─── 일괄 작업 ───

  // 여러 항목을 컬렉션으로 일괄 이동
  async function bulkMoveToCollection(collectionId, mediaIds, onProgress = null) {
    const batchSize = 20;
    let processed = 0;

    for (let i = 0; i < mediaIds.length; i += batchSize) {
      const batch = mediaIds.slice(i, i + batchSize);
      await addToCollection(collectionId, batch);
      processed += batch.length;
      if (onProgress) onProgress(processed, mediaIds.length);
      if (i + batchSize < mediaIds.length) await sleep(1000);
    }
  }

  // 여러 항목을 일괄 저장 해제
  async function bulkUnsave(mediaIds, onProgress = null) {
    let processed = 0;
    for (const id of mediaIds) {
      await unsaveMedia(id);
      processed++;
      if (onProgress) onProgress(processed, mediaIds.length);
      await sleep(500);
    }
  }

  // 여러 항목을 컬렉션에서 일괄 제거
  async function bulkRemoveFromCollection(collectionId, mediaIds, onProgress = null) {
    const batchSize = 20;
    let processed = 0;

    for (let i = 0; i < mediaIds.length; i += batchSize) {
      const batch = mediaIds.slice(i, i + batchSize);
      await removeFromCollection(collectionId, batch);
      processed += batch.length;
      if (onProgress) onProgress(processed, mediaIds.length);
      if (i + batchSize < mediaIds.length) await sleep(1000);
    }
  }

  // ─── 사용자 정보 ───

  // 현재 로그인된 사용자 정보 가져오기
  async function getCurrentUser() {
    try {
      const data = await apiRequest('https://www.instagram.com/api/v1/accounts/current_user/?edit=true');
      return data.user || null;
    } catch (e) {
      // 세션 오류는 상위로 전파
      if (e.isSessionError) throw e;
      console.warn('사용자 정보를 가져올 수 없습니다:', e);
      return null;
    }
  }

  // ─── 유틸리티 ───

  function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  // 미디어 아이템에서 유용한 정보 추출
  function parseMediaItem(item) {
    const media = item.media || item;
    const user = media.user || {};
    const imageVersions = media.image_versions2;
    const carouselMedia = media.carousel_media;

    let thumbnailUrl = '';
    if (imageVersions && imageVersions.candidates && imageVersions.candidates.length > 0) {
      // 가장 작은 이미지를 썸네일로 사용
      const sorted = [...imageVersions.candidates].sort((a, b) => a.width - b.width);
      thumbnailUrl = sorted[0].url;
    } else if (carouselMedia && carouselMedia.length > 0) {
      const first = carouselMedia[0];
      if (first.image_versions2 && first.image_versions2.candidates) {
        const sorted = [...first.image_versions2.candidates].sort((a, b) => a.width - b.width);
        thumbnailUrl = sorted[0].url;
      }
    }

    let fullUrl = '';
    if (imageVersions && imageVersions.candidates && imageVersions.candidates.length > 0) {
      fullUrl = imageVersions.candidates[0].url;
    } else if (carouselMedia && carouselMedia.length > 0) {
      const first = carouselMedia[0];
      if (first.image_versions2 && first.image_versions2.candidates) {
        fullUrl = first.image_versions2.candidates[0].url;
      }
    }

    return {
      id: media.pk || media.id,
      code: media.code,
      mediaType: media.media_type, // 1=photo, 2=video, 8=carousel
      thumbnailUrl,
      fullUrl,
      caption: media.caption?.text || '',
      username: user.username || '',
      profilePicUrl: user.profile_pic_url || '',
      takenAt: media.taken_at ? new Date(media.taken_at * 1000) : null,
      savedAt: item.saved_at ? new Date(item.saved_at * 1000) : null,
      likeCount: media.like_count || 0,
      commentCount: media.comment_count || 0,
      isVideo: media.media_type === 2,
      isCarousel: media.media_type === 8,
      carouselCount: carouselMedia ? carouselMedia.length : 0,
      permalink: media.code ? `https://www.instagram.com/p/${media.code}/` : '',
    };
  }

  // Public API
  return {
    getSavedPosts,
    getAllSavedPosts,
    getSavedPostsBatch,
    getCollections,
    getCollectionPosts,
    getAllCollectionPosts,
    getCollectionPostsBatch,
    createCollection,
    renameCollection,
    deleteCollection,
    addToCollection,
    removeFromCollection,
    unsaveMedia,
    saveMedia,
    bulkMoveToCollection,
    bulkUnsave,
    bulkRemoveFromCollection,
    parseMediaItem,
    getCurrentUser,
  };
})();
