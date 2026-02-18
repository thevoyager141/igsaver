// Instagram Saved Manager - Background Service Worker

// 팝업에서의 메시지를 콘텐츠 스크립트로 전달
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'toggleOverlay') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs[0]) {
        chrome.tabs.sendMessage(tabs[0].id, { action: 'toggleOverlay' });
      }
    });
  }
  return true;
});

// 콘텐츠 스크립트에서 팝업 메시지 수신 처리
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'toggleOverlay' && sender.tab) {
    // 이미 콘텐츠 스크립트에서 처리됨
  }
});
