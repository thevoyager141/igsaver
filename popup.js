document.addEventListener('DOMContentLoaded', () => {
  const btn = document.getElementById('btn-open');
  const status = document.getElementById('status');
  const settingGroup = document.getElementById('setting-batch');
  const customInput = document.getElementById('custom-count');
  const customInputWrapper = document.getElementById('setting-custom-input');
  const presetValues = [24, 100, 500, 1000];

  // ─── 설정값 로드 ───
  chrome.storage.local.get({ loadBatchSize: 100 }, (result) => {
    const currentSize = result.loadBatchSize;
    setActiveOption(currentSize);
  });

  // 옵션 클릭 이벤트
  settingGroup.querySelectorAll('.setting-option').forEach(option => {
    option.addEventListener('click', (e) => {
      // 커스텀 입력 필드 클릭 시 라벨 재선택 방지
      if (e.target.id === 'custom-count') return;

      const value = option.dataset.value;

      if (value === 'custom') {
        // 직접 입력 선택
        setActiveOption('custom');
        customInput.focus();
      } else {
        const numValue = parseInt(value);
        setActiveOption(numValue);
        chrome.storage.local.set({ loadBatchSize: numValue });
      }
    });
  });

  // 직접 입력 값 변경 시 저장
  customInput.addEventListener('change', () => {
    const val = parseInt(customInput.value);
    if (val && val >= 1 && val <= 10000) {
      chrome.storage.local.set({ loadBatchSize: val });
    }
  });

  // Enter 키로도 저장
  customInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      const val = parseInt(customInput.value);
      if (val && val >= 1 && val <= 10000) {
        chrome.storage.local.set({ loadBatchSize: val });
      }
    }
  });

  function setActiveOption(value) {
    const isCustom = value === 'custom' || (typeof value === 'number' && !presetValues.includes(value));

    settingGroup.querySelectorAll('.setting-option').forEach(opt => {
      const optValue = opt.dataset.value;
      if (isCustom) {
        opt.classList.toggle('active', optValue === 'custom');
        opt.querySelector('input[type="radio"]').checked = (optValue === 'custom');
      } else {
        const optNum = parseInt(optValue);
        opt.classList.toggle('active', optNum === value);
        opt.querySelector('input[type="radio"]').checked = (optNum === value);
      }
    });

    // 직접 입력 필드 표시/숨기기
    if (isCustom) {
      customInputWrapper.style.display = 'block';
      if (typeof value === 'number') {
        customInput.value = value;
      }
    } else {
      customInputWrapper.style.display = 'none';
    }
  }

  // ─── Instagram 탭 확인 ───
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs[0];
    if (tab && tab.url && tab.url.includes('instagram.com')) {
      btn.disabled = false;
      status.textContent = 'Instagram에 연결됨';
      status.classList.add('active');
    } else {
      btn.disabled = true;
      status.textContent = 'Instagram 탭에서만 작동합니다';
    }
  });

  btn.addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs[0];
      if (tab) {
        chrome.tabs.sendMessage(tab.id, { action: 'toggleOverlay' });
        window.close();
      }
    });
  });
});
