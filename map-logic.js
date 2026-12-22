// map-logic.js v3.70 (導航按鈕下移一格+紫色底色、restoreMapSelection 同步 ns.selectedDot/ns.activeLabelSpan)

(function () {
    'use strict';

    // =========================================================================
    // 1. 全域命名空間與狀態管理
    // =========================================================================
    const ns = {
        map: null,
        markers: L.featureGroup(),
        navButtons: L.featureGroup(),
        geoJsonLayers: L.featureGroup(),
        allKmlFeatures: [],
        currentKmlLayerId: null,
        isLoadingKml: false
    };
    window.mapNamespace = ns;

    // =========================================================================
    // 1.1 導航文字按鈕、高亮文字複製與必要樣式輔助
    // =========================================================================
    function getGoogleMapsDirUrl(latlng) {
        if (!latlng) return null;
        const lat = typeof latlng.lat === 'number' ? latlng.lat : latlng[0];
        const lng = typeof latlng.lng === 'number' ? latlng.lng : latlng[1];
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
    }

    function openNavigationForLatLng(latlng) {
        const url = getGoogleMapsDirUrl(latlng);
        if (!url) return;
        window.open(url, '_blank');
    }

    function ensureIntegratedStyles() {
        if (document.getElementById('map-logic-integrated-styles')) return;
        const style = document.createElement('style');
        style.id = 'map-logic-integrated-styles';
        style.textContent = `
            .nav-button-icon {
                background: transparent !important;
                border: none !important;
            }
            .marker-label span {
                pointer-events: none;
                cursor: default;
            }
            .marker-label span.label-active {
                pointer-events: auto;
                cursor: pointer;
                user-select: text;
                -webkit-user-select: text;
            }
            .nav-text-action-wrapper {
                position: fixed;
                left: 50%;
                bottom: 112px;
                transform: translateX(-50%);
                display: none;
                align-items: center;
                justify-content: center;
                z-index: 1005;
                pointer-events: none;
            }
            .nav-text-action-wrapper.visible {
                display: flex;
            }
            .nav-text-action-btn {
                pointer-events: auto;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                min-width: 118px;
                padding: 9px 18px;
                border: none;
                border-radius: 8px;
                background: #FF00FF;
                color: #ffffff;
                font-size: 15px;
                font-weight: 700;
                letter-spacing: 0.04em;
                box-shadow: 0 3px 10px rgba(255, 0, 255, 0.35);
                cursor: pointer;
                transition: transform 0.12s ease, background-color 0.12s ease;
            }
            .nav-text-action-btn:active {
                transform: scale(0.97);
                background: #d900d9;
            }
            .nav-text-action-dot {
                display: none;
            }
            .nav-text-action-icon {
                width: 18px;
                height: 18px;
                object-fit: contain;
                flex-shrink: 0;
            }
        `;
        document.head.appendChild(style);
    }

    function ensureNavTextButton() {
        let wrapper = document.getElementById('navTextActionWrapper');
        if (!wrapper) {
            wrapper = document.createElement('div');
            wrapper.id = 'navTextActionWrapper';
            wrapper.className = 'nav-text-action-wrapper';
            wrapper.innerHTML = `
                <button id="navTextActionBtn" type="button" class="nav-text-action-btn" aria-label="導航">
                    <img src="logo.ico" alt="" class="nav-text-action-icon" aria-hidden="true" />
                    <span>導航</span>
                </button>
            `;
            document.body.appendChild(wrapper);

            const btn = wrapper.querySelector('#navTextActionBtn');
            if (btn) {
                btn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    const targetLatLng = ns.currentNavLatLng || (
                        Array.isArray(window.currentSelectedPoint?.geometry?.coordinates)
                            ? L.latLng(
                                window.currentSelectedPoint.geometry.coordinates[1],
                                window.currentSelectedPoint.geometry.coordinates[0]
                            )
                            : null
                    );
                    if (targetLatLng) {
                        openNavigationForLatLng(targetLatLng);
                    }
                });
            }
        }
        return wrapper;
    }

    function setNavTextButtonVisible(visible, latlng = null) {
        const wrapper = ensureNavTextButton();
        if (visible && latlng) {
            ns.currentNavLatLng = latlng;
            wrapper.classList.add('visible');
        } else {
            ns.currentNavLatLng = null;
            wrapper.classList.remove('visible');
        }
    }

    async function copyTextToClipboard(text) {
        if (!text) return false;

        if (navigator.clipboard && window.isSecureContext) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (_) {
                // fallback below
            }
        }

        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.setAttribute('readonly', '');
        textarea.style.position = 'fixed';
        textarea.style.top = '-9999px';
        textarea.style.left = '-9999px';
        document.body.appendChild(textarea);
        textarea.select();
        textarea.setSelectionRange(0, textarea.value.length);

        let ok = false;
        try {
            ok = document.execCommand('copy');
        } catch (_) {
            ok = false;
        }
        document.body.removeChild(textarea);
        return ok;
    }

    function initHighlightedLabelCopy() {
        if (ns._labelCopyBound) return;
        ns._labelCopyBound = true;

        document.addEventListener('click', async (e) => {
            const activeLabel = e.target.closest('.marker-label span.label-active');
            if (!activeLabel) return;

            e.preventDefault();
            e.stopPropagation();

            const text = (activeLabel.textContent || '').trim();
            if (!text) return;

            const ok = await copyTextToClipboard(text);
            if (typeof window.showMessageCustom === 'function') {
                window.showMessageCustom({
                    title: ok ? '已複製' : '複製失敗',
                    message: ok ? `已複製：${text}` : '請手動長按複製文字',
                    autoClose: true,
                    autoCloseDelay: 1200
                });
            }
        }, true);
    }

    // =========================================================================
    // 2. 地圖初始化、底圖與控制項掛載 (DOMContentLoaded)
    // =========================================================================
    document.addEventListener('DOMContentLoaded', () => {
        if (typeof L === 'undefined') {
            console.error('Leaflet 未載入，無法初始化地圖。');
            return;
        }

        // --- 2.1 初始化地圖 ---
        ns.map = L.map('map', {
            preferCanvas: true,
            attributionControl: true,
            zoomControl: false,
            maxZoom: 25,
            minZoom: 5
        }).setView([23.6, 120.9], 8);

        // --- 2.2 建立 Leaflet 缺失的 bottomcenter 容器 ---
        if (ns.map._controlContainer && !ns.map._controlCorners['bottomcenter']) {
            ns.map._controlCorners['bottomcenter'] = L.DomUtil.create(
                'div',
                'leaflet-bottomcenter',
                ns.map._controlContainer
            );
        }

        // --- 2.3 設定全域變數提供給 audit-module.js 使用 ---
        window.map = ns.map;
        window.geoJsonLayers = ns.geoJsonLayers;
        window.markers = ns.markers;
        window.mapNamespace = ns;

        // --- 2.4 啟動清查系統底部控制選單與整合 UI ---
        ensureIntegratedStyles();
        ensureNavTextButton();
        initHighlightedLabelCopy();
        if (window.initBottomAuditControl) {
            window.initBottomAuditControl(ns.map);
        }

        // --- 2.5 基本底圖定義與還原 ---
        const baseLayers = {
            'Google 街道圖': L.tileLayer('https://mt1.google.com/vt/lyrs=m&x={x}&y={y}&z={z}', {
                attribution: 'Google Maps',
                maxZoom: 25,
                maxNativeZoom: 20
            }),
            'Google 衛星圖': L.tileLayer('https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', {
                attribution: 'Google Maps',
                maxZoom: 25,
                maxNativeZoom: 20
            }),
            'Google 地形圖': L.tileLayer('https://mt1.google.com/vt/lyrs=p&x={x}&y={y}&z={z}', {
                attribution: 'Google Maps',
                maxZoom: 25,
                maxNativeZoom: 20
            }),
            'OpenStreetMap': L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
                attribution: 'c <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
                maxZoom: 25,
                maxNativeZoom: 20
            })
        };

        try {
            const lastLayerName = localStorage.getItem('lastBaseLayer');
            if (lastLayerName && baseLayers[lastLayerName]) {
                baseLayers[lastLayerName].addTo(ns.map);
                console.info(`已還原上次使用的圖層：${lastLayerName}`);
            } else {
                if (lastLayerName) {
                    console.warn(`找不到記憶圖層 "${lastLayerName}"，已清除記錄。`);
                    localStorage.removeItem('lastBaseLayer');
                }
                baseLayers['Google 街道圖'].addTo(ns.map);
            }
        } catch (e) {
            console.warn('讀取 localStorage 時發生錯誤，使用預設圖層。', e);
            baseLayers['Google 街道圖'].addTo(ns.map);
        }

        // --- 2.6 將圖層群組加入地圖並設定 z-index ---
        ns.geoJsonLayers.addTo(ns.map);
        ns.markers.addTo(ns.map);
        ns.navButtons.addTo(ns.map);

        try {
            ns.map.getPane('markerPane').style.zIndex = 600;
            ns.map.getPane('overlayPane').style.zIndex = 500;
        } catch (e) {
            console.debug('設定 pane zIndex 時發生錯誤：', e);
        }

        // --- 2.7 自動清理 24 小時前的過期快取 ---
        cleanupOldCache();

        // --- 2.8 縮放控制項（右上） ---
        L.control.zoom({ position: 'topright' }).addTo(ns.map);

        // --- 2.9 掛載自訂定位控制項（右上） ---
        new LocateMeControl({ position: 'topright' }).addTo(ns.map);

        // --- 2.10 圖層切換控制項（右上） ---
        const layerControl = L.control.layers(baseLayers, null, { position: 'topright' }).addTo(ns.map);
        ns.map.on('baselayerchange', function (e) {
            console.info("基本圖層已變更:", e.name);
            try {
                localStorage.setItem('lastBaseLayer', e.name);
            } catch (err) {
                console.warn('無法寫入 localStorage: ', err);
            }
            const controlContainer = layerControl.getContainer();
            if (controlContainer && controlContainer.classList.contains('leaflet-control-layers-expanded')) {
                controlContainer.classList.remove('leaflet-control-layers-expanded');
            }
        });

        // --- 2.11 地圖空白處點擊：收合搜尋、取消標籤高亮與導航按鈕 ---
        ns.map.on('click', () => {
            const searchResults = document.getElementById('searchResults');
            const searchContainer = document.getElementById('searchContainer');
            if (searchResults) {
                searchResults.style.display = 'none';
                searchContainer?.classList.remove('search-active');
            }
            const searchBox = document.getElementById('searchBox');
            if (searchBox) {
                searchBox.value = '';
            }
            document.querySelectorAll('.marker-label span.label-active').forEach(el => {
                el.classList.remove('label-active');
            });
            ns.navButtons.clearLayers();
            setNavTextButtonVisible(false);
        });
    });

    // =========================================================================
    // 3. 快取清理輔助函式
    // =========================================================================
    function cleanupOldCache() {
        const now = Date.now();
        const EXPIRE_LIMIT = 24 * 60 * 60 * 1000; // 24小時毫秒數
        let count = 0;
        Object.keys(localStorage).forEach(key => {
            if (key.startsWith('kml_time_')) {
                const timestamp = parseInt(localStorage.getItem(key), 10);
                if (isNaN(timestamp) || (now - timestamp > EXPIRE_LIMIT)) {
                    const kmlId = key.replace('kml_time_', '');
                    localStorage.removeItem(`kml_data_${kmlId}`);
                    localStorage.removeItem(`kml_time_${kmlId}`);
                    count++;
                }
            }
        });
        if (count > 0) console.log(`[系統] 已自動清理 ${count} 個過期的圖層快取。`);
    }

    // =========================================================================
    // 4. 定位控制項 (開啟自動定位不 zoom in；手動點擊才 zoom in)
    // =========================================================================
    const LocateMeControl = L.Control.extend({
        _userLocationMarker: null,
        _userLocationCircle: null,
        _watchId: null,
        _zoomOnNextFix: false,    // 僅在手動點擊定位按鈕時為 true，拿到座標後 zoom 到藍點中心
        _hasRefreshedAfterAutoLocate: false, // 自動定位首次完成後是否已補做 forceMapRefresh
        _button: null,
        _currentLatLng: null,     // 目前畫面上的平滑座標（用於動畫補間）
        _animFrameId: null,       // 動畫 ID，避免重複排程衝突
        _trackingEnabled: false,  // 是否處於常開定位模式
        _isLocating: false,       // 是否正在等待定位結果（控制紅底）
        _visibilityHandler: null, // 畫面可見性事件參考

        onAdd: function () {
            const container = L.DomUtil.create('div', 'leaflet-bar leaflet-control leaflet-control-locate-me');
            const button = L.DomUtil.create('a', '', container);
            button.href = '#';
            button.title = '定位目前位置';
            button.setAttribute('role', 'button');
            button.setAttribute('aria-label', '定位目前位置');
            button.innerHTML = `<span class="material-symbols-outlined" style="font-size: 24px; line-height: 30px;">my_location</span>`;

            this._button = button;

            L.DomEvent.on(button, 'click', this._handleLocateClick, this);

            this._visibilityHandler = this._handleVisibilityChange.bind(this);
            document.addEventListener('visibilitychange', this._visibilityHandler);

            // 開啟網頁自動定位：只顯示藍點，不自動 zoom in
            this._activateTracking(false);

            return container;
        },

        onRemove: function () {
            if (this._visibilityHandler) {
                document.removeEventListener('visibilitychange', this._visibilityHandler);
                this._visibilityHandler = null;
            }
            this._trackingEnabled = false;
            this._zoomOnNextFix = false;
            this._hasRefreshedAfterAutoLocate = false;
            this._setLocatingState(false);
            this._resetWatchAndAnimation(true);
        },

        // 啟動或重新觸發常開定位：先清掉舊藍點，避免重複疊加
        _activateTracking: function (zoomToBlueDot = false) {
            this._clearLocationMarkers();
            this._trackingEnabled = true;
            this._zoomOnNextFix = Boolean(zoomToBlueDot);
            if (!this._zoomOnNextFix) {
                this._hasRefreshedAfterAutoLocate = false;
            }
            this._setLocatingState(true);
            this._startWatchLoop();
        },

        // 手動點擊按鈕：重新定位並 zoom 到藍點中心
        _handleLocateClick: function (e) {
            L.DomEvent.stopPropagation(e);
            L.DomEvent.preventDefault(e);
            this._activateTracking(true);
        },

        // 畫面離開時暫停定位；回到畫面時立即恢復自動定位（不自動 zoom in）
        _handleVisibilityChange: function () {
            if (!this._trackingEnabled) return;

            if (document.hidden) {
                this._zoomOnNextFix = false;
                this._setLocatingState(false);
                this._resetWatchAndAnimation(true);
            } else {
                this._activateTracking(false);
            }
        },

        // 啟動定位監聽
        _startWatchLoop: function () {
            if (!navigator.geolocation) {
                this._handleLocationFailure();
                return;
            }

            // 重啟前先清理舊的監聽與動畫
            this._resetWatchAndAnimation(false);

            this._watchId = navigator.geolocation.watchPosition(
                (pos) => this._handleLocationSuccess(pos),
                () => this._handleLocationFailure(),
                {
                    enableHighAccuracy: true,
                    maximumAge: 0,
                    timeout: 10000
                }
            );
        },

        // 定位成功處理
        _handleLocationSuccess: function (pos) {
            const lat = pos?.coords?.latitude;
            const lng = pos?.coords?.longitude;
            const isValidCoord = typeof lat === 'number' && typeof lng === 'number'
                && Number.isFinite(lat) && Number.isFinite(lng);

            if (!isValidCoord) {
                this._handleLocationFailure();
                return;
            }

            const latlng = [lat, lng];
            const accuracy = typeof pos.coords.accuracy === 'number' && Number.isFinite(pos.coords.accuracy)
                ? pos.coords.accuracy
                : 0;

            // 定位完成：移除紅底
            this._setLocatingState(false);

            // 僅在手動點擊定位按鈕時才 zoom in 到藍點中心
            if (this._zoomOnNextFix) {
                ns.map.setView(latlng, 16);
                this._zoomOnNextFix = false;
            } else if (!this._hasRefreshedAfterAutoLocate) {
                // 自動定位不會觸發 setView/zoomend，首次拿到座標完成後主動補一次地圖互動刷新
                this._hasRefreshedAfterAutoLocate = true;
                setTimeout(() => {
                    if (typeof window.forceMapRefresh === 'function') {
                        window.forceMapRefresh(false);
                    }
                }, 100);
            }

            this._updateLocation(latlng, accuracy);
        },

        // 定位不到時：不顯示藍點，不用訊息
        _handleLocationFailure: function () {
            this._setLocatingState(false);
            this._clearLocationMarkers();
        },

        // 清除 watch 與動畫（可選擇是否一併移除藍點）
        _resetWatchAndAnimation: function (clearMarkers = false) {
            if (this._watchId !== null) {
                navigator.geolocation.clearWatch(this._watchId);
                this._watchId = null;
            }
            if (this._animFrameId !== null) {
                cancelAnimationFrame(this._animFrameId);
                this._animFrameId = null;
            }
            if (clearMarkers) {
                this._clearLocationMarkers();
            } else {
                this._currentLatLng = null;
            }
        },

        // 更新使用者藍點與誤差圓（含平滑補間動畫）
        _updateLocation: function (latlng, accuracy) {
            const radius = Math.max(accuracy / 2, 10);

            if (!this._userLocationMarker || !this._currentLatLng) {
                this._currentLatLng = latlng;

                this._userLocationMarker = L.marker(latlng, {
                    icon: L.divIcon({
                        className: 'user-location-dot',
                        iconSize: [16, 16],
                        iconAnchor: [8, 8]
                    }),
                    interactive: false
                }).addTo(ns.map);

                this._userLocationCircle = L.circle(latlng, radius, {
                    color: '#1a73e8',
                    fillColor: '#1a73e8',
                    fillOpacity: 0.15,
                    weight: 2,
                    interactive: false
                }).addTo(ns.map);
                return;
            }

            const startLatLng = this._currentLatLng;
            const targetLatLng = latlng;
            const startTime = performance.now();
            const duration = 800;

            if (this._animFrameId !== null) {
                cancelAnimationFrame(this._animFrameId);
            }

            const animateMarker = (currentTime) => {
                const elapsed = currentTime - startTime;
                const progress = Math.min(elapsed / duration, 1);
                const easeProgress = 1 - Math.pow(1 - progress, 3);

                const currentLat = startLatLng[0] + (targetLatLng[0] - startLatLng[0]) * easeProgress;
                const currentLng = startLatLng[1] + (targetLatLng[1] - startLatLng[1]) * easeProgress;
                const interpolatedLatLng = [currentLat, currentLng];

                this._userLocationMarker.setLatLng(interpolatedLatLng);
                if (this._userLocationCircle) {
                    this._userLocationCircle.setLatLng(interpolatedLatLng);
                    this._userLocationCircle.setRadius(radius);
                }

                this._currentLatLng = interpolatedLatLng;

                if (progress < 1) {
                    this._animFrameId = requestAnimationFrame(animateMarker);
                } else {
                    this._animFrameId = null;
                }
            };

            this._animFrameId = requestAnimationFrame(animateMarker);
        },

        // 移除藍點與誤差圓
        _clearLocationMarkers: function () {
            if (this._animFrameId !== null) {
                cancelAnimationFrame(this._animFrameId);
                this._animFrameId = null;
            }
            if (this._userLocationMarker) {
                ns.map.removeLayer(this._userLocationMarker);
                this._userLocationMarker = null;
            }
            if (this._userLocationCircle) {
                ns.map.removeLayer(this._userLocationCircle);
                this._userLocationCircle = null;
            }
            this._currentLatLng = null;
        },

        // 定位中顯示紅底，定位完成恢復原樣
        _setLocatingState: function (isLocating) {
            this._isLocating = Boolean(isLocating);
            if (!this._button) return;

            this._button.style.backgroundColor = this._isLocating ? 'red' : '';
            this._button.style.color = this._isLocating ? 'white' : '';
        }
    });

    // =========================================================================
    // 5. 自訂訊息視窗 UI (showMessageCustom / closeMessageCustom)
    // =========================================================================
    let messageAutoCloseTimer = null;
    const clearMessageAutoCloseTimer = () => {
        if (messageAutoCloseTimer !== null) {
            clearTimeout(messageAutoCloseTimer);
            messageAutoCloseTimer = null;
        }
    };

    window.showMessageCustom = function ({
        title = '',
        message = '',
        buttonText = '確定',
        autoClose = false,
        autoCloseDelay = 3000,
        onClose = null,
        onConfirm = null
    } = {}) {
        clearMessageAutoCloseTimer();

        const overlay = document.querySelector('.message-box-overlay');
        if (!overlay) {
            console.warn('找不到 .message-box-overlay 元素，無法顯示訊息。', title, message);
            if (typeof onClose === 'function') onClose();
            return;
        }
        const content = overlay.querySelector('.message-box-content');
        if (!content) {
            console.warn('.message-box-content 不存在');
            if (typeof onClose === 'function') onClose();
            return;
        }
        const header = content.querySelector('h3');
        const paragraph = content.querySelector('p');
        const button = content.querySelector('button');

        if (header) header.textContent = title;
        if (paragraph) paragraph.textContent = message;
        if (button) {
            button.textContent = buttonText;
            button.onclick = () => {
                clearMessageAutoCloseTimer();
                overlay.classList.remove('visible');
                if (typeof onConfirm === 'function') onConfirm();
                if (typeof onClose === 'function') onClose();
            };
        }

        overlay.classList.add('visible');

        if (autoClose) {
            messageAutoCloseTimer = setTimeout(() => {
                messageAutoCloseTimer = null;
                overlay.classList.remove('visible');
                if (typeof onClose === 'function') onClose();
            }, autoCloseDelay);
        }
    };

    window.closeMessageCustom = function () {
        clearMessageAutoCloseTimer();
        const overlay = document.querySelector('.message-box-overlay');
        if (overlay) {
            overlay.classList.remove('visible');
        }
    };

    // =========================================================================
    // 6. GeoJSON 圖層繪製與清除 (純粹圖層繪製，無清查邏輯)
    // =========================================================================
    window.addGeoJsonLayers = function (geojsonFeatures = []) {
        if (!ns.map) return;

        // 1. 清除舊圖層與標記
        ns.geoJsonLayers.clearLayers();
        ns.markers.clearLayers();
        ns.navButtons.clearLayers();

        // 2. 預設純粹點位樣式 (僅在 feature.properties 完全未定義色彩時備用)
        const defaultStyle = {
            radius: 8,
            fillColor: "#3388ff", // 標準藍色
            fillOpacity: 0.85,
            color: "#ffffff",     // 白色外框
            weight: 2,
            opacity: 1,
            interactive: true
        };

        const canvasRenderer = L.canvas({ padding: 0.1 });

        // 單點追蹤狀態（掛在 ns 上，讓 restoreMapSelection 也能同步避免黃圈殘留）
        ns.selectedDot = null;
        ns.activeLabelSpan = null;

        const resetDotStyle = (dot) => {
            if (!dot || !dot.feature) return;
            dot.setStyle({
                ...defaultStyle,
                radius: dot.feature.properties?.radius || defaultStyle.radius,
                fillColor: dot.feature.properties?.fillColor || defaultStyle.fillColor,
                fillOpacity: dot.feature.properties?.fillOpacity ?? defaultStyle.fillOpacity,
                color: dot.feature.properties?.color || defaultStyle.color,
                weight: dot.feature.properties?.weight ?? defaultStyle.weight
            });
        };
        ns.resetDotStyle = resetDotStyle;

        const clearDotSelection = () => {
            window.currentSelectedPoint = null;
            if (ns.selectedDot) {
                resetDotStyle(ns.selectedDot);
                ns.selectedDot = null;
            }
            if (ns.activeLabelSpan) {
                ns.activeLabelSpan.classList.remove('label-active');
                ns.activeLabelSpan = null;
            }
            document.querySelectorAll('.marker-label span.label-active').forEach(s => {
                s.classList.remove('label-active');
            });
            ns.navButtons.clearLayers();
            setNavTextButtonVisible(false);
        };

        // 3. 逐一繪製 Feature
        geojsonFeatures.forEach(feature => {
            const type = feature?.geometry?.type;
            const coords = feature?.geometry?.coordinates;
            if (!type || !coords) return;

            // --- 處理點位 (Point) ---
            if (type === 'Point') {
                const latlng = L.latLng(coords[1], coords[0]);
                const name = feature.properties?.name || feature.properties?.title || '未命名';
                const labelId = `label-${String(coords[1])}-${String(coords[0])}`.replace(/\./g, '_');

                const featureStyle = {
                    ...defaultStyle,
                    radius: feature.properties?.radius || defaultStyle.radius,
                    fillColor: feature.properties?.fillColor || defaultStyle.fillColor,
                    fillOpacity: feature.properties?.fillOpacity ?? defaultStyle.fillOpacity,
                    color: feature.properties?.color || defaultStyle.color
                };

                const dot = L.circleMarker(latlng, {
                    renderer: canvasRenderer,
                    ...featureStyle
                });

                dot.feature = feature;

                // 點擊事件：選取高亮與發送選取點位（單點追蹤，不遍歷全部點位）
                dot.on('click', (e) => {
                    L.DomEvent.stopPropagation(e);

                    window.currentSelectedPoint = feature;

                    if (ns.selectedDot && ns.selectedDot !== dot) {
                        resetDotStyle(ns.selectedDot);
                    }
                    ns.selectedDot = dot;

                    // 高亮當前點 (套用黃色邊框)
                    dot.setStyle({ weight: 4, color: '#ffff00' });

                    if (ns.activeLabelSpan) {
                        ns.activeLabelSpan.classList.remove('label-active');
                        ns.activeLabelSpan = null;
                    }
                    const targetSpan = document.getElementById(labelId);
                    if (targetSpan) {
                        targetSpan.classList.add('label-active');
                        ns.activeLabelSpan = targetSpan;
                    }

                    if (typeof window.createNavButton === 'function') {
                        window.createNavButton(latlng, name);
                    }
                });

                ns.markers.addLayer(dot);

                // 標籤處理
                const label = L.marker(latlng, {
                    icon: L.divIcon({
                        className: 'marker-label',
                        html: `<span id="${labelId}">${name}</span>`,
                        iconSize: [null, null],
                        iconAnchor: [0, 0]
                    }),
                    interactive: false,
                    zIndexOffset: 500
                });
                ns.markers.addLayer(label);
            }
            // --- 處理線條與多邊形 (LineString / Polygon) ---
            else if (type === 'LineString' || type === 'Polygon') {
                const layer = L.geoJSON(feature, {
                    renderer: canvasRenderer,
                    style: { color: '#FF0000', weight: 3 }
                }).addTo(ns.geoJsonLayers);

                layer.on('click', function (e) {
                    L.DomEvent.stopPropagation(e);
                    window.currentSelectedPoint = feature;
                    let centerPoint = (type === 'Polygon')
                        ? window.getPolygonCentroid(feature.geometry.coordinates[0])
                        : window.getLineStringMidpoint(feature.geometry.coordinates);

                    if (centerPoint && typeof window.createNavButton === 'function') {
                        window.createNavButton(L.latLng(centerPoint[1], centerPoint[0]), feature.properties?.name || feature.properties?.title);
                    }
                });
            }
        });

        // 4. 點擊地圖空白處：解除點位選取高亮（避免重複綁定 map 事件）
        if (ns._clearSelectionHandler) {
            ns.map.off('click', ns._clearSelectionHandler);
        }
        ns._clearSelectionHandler = clearDotSelection;
        ns.map.on('click', ns._clearSelectionHandler);

        // 保存傳入的圖層資料
        ns.allKmlFeatures = geojsonFeatures;
    };

    // 清除所有 KML/GeoJSON 圖層、標記、導航按鈕
    window.clearAllKmlLayers = function () {
        ns.markers.clearLayers();
        ns.navButtons.clearLayers();
        setNavTextButtonVisible(false);
        ns.geoJsonLayers.clearLayers();
        window.allKmlFeatures = [];
        ns.allKmlFeatures = [];
        ns.currentKmlLayerId = null;
        console.info('所有 KML 圖層和相關數據已清除。');
    };

    // =========================================================================
    // 7. 導航按鈕模組 (v2.02 Canvas 相容版)
    // =========================================================================
    function renderNavMarkerOnly(latlng, name) {
        if (!ns.map || !latlng) return;

        ns.navButtons.clearLayers();

        const googleMapsUrl = getGoogleMapsDirUrl(latlng);
        setNavTextButtonVisible(true, latlng);

        const buttonHtml = `
           <div class="nav-button-content">
               <img src="https://i0.wp.com/canadasafetycouncil.org/wp-content/uploads/2018/08/offroad.png" alt="導航" />
           </div>
        `;

        const buttonIcon = L.divIcon({
            className: 'nav-button-icon',
            html: buttonHtml,
            iconSize: [50, 50],
            iconAnchor: [25, 25]
        });

        const navMarker = L.marker(latlng, {
            icon: buttonIcon,
            zIndexOffset: 5000,
            interactive: true
        }).addTo(ns.navButtons);

        navMarker.on('click', function (e) {
            L.DomEvent.stopPropagation(e);
            if (googleMapsUrl) {
                window.open(googleMapsUrl, '_blank');
            }
        });

        console.info(`已為 ${name || '點位'} 創建導航圖示 (${latlng.lat}, ${latlng.lng})`);
    }

    window.createNavButton = function (latlng, name) {
        if (!ns.map) {
            console.error("地圖尚未初始化。");
            return;
        }

        renderNavMarkerOnly(latlng, name);

        // 地圖自動對焦到該位置
        try {
            ns.map.panTo(latlng, { animate: true, duration: 0.5 });
        } catch (e) {
            ns.map.setView(latlng);
        }
    };

    // =========================================================================
    // 7.1 選取狀態還原模組 (集中於 map-logic.js，相容 audit-module.js 著色)
    // =========================================================================
    function resolvePointKey(target) {
        if (!target) return '';
        if (typeof target === 'string') return target.trim();
        const props = target.feature?.properties || target.options?.properties || target.properties || {};
        return String(props.auditPointKey || props.name || props.title || target.id || '').trim();
    }

    function resolveLatLng(target, matchedLayer) {
        if (matchedLayer && typeof matchedLayer.getLatLng === 'function') {
            return matchedLayer.getLatLng();
        }
        if (target && typeof target.getLatLng === 'function') {
            return target.getLatLng();
        }
        const coords = target?.feature?.geometry?.coordinates || target?.geometry?.coordinates;
        if (Array.isArray(coords) && coords.length >= 2) {
            const lng = Number(coords[0]);
            const lat = Number(coords[1]);
            if (Number.isFinite(lat) && Number.isFinite(lng)) {
                return L.latLng(lat, lng);
            }
        }
        if (ns.currentNavLatLng) {
            return ns.currentNavLatLng;
        }
        return null;
    }

    window.restoreMapSelection = function (target = null, options = {}) {
        const { pan = false } = options || {};
        const map = ns.map;
        if (!map) return null;

        const candidate = target || window.currentSelectedPoint;
        if (!candidate) return null;

        const targetKey = resolvePointKey(candidate);
        let matchedLayer = null;

        ns.markers.eachLayer((layer) => {
            if (matchedLayer) return;
            if (typeof layer.setStyle !== 'function') return;
            const key = resolvePointKey(layer);
            if (targetKey && key === targetKey) {
                matchedLayer = layer;
            }
        });

        if (!matchedLayer && targetKey) {
            map.eachLayer((layer) => {
                if (matchedLayer) return;
                if (typeof layer.setStyle !== 'function') return;
                const key = resolvePointKey(layer);
                if (key === targetKey) {
                    matchedLayer = layer;
                }
            });
        }

        // 若該點位在清查模式下被隱藏（interactive === false），不強制拉回選取
        if (matchedLayer && matchedLayer.options && matchedLayer.options.interactive === false) {
            setNavTextButtonVisible(false);
            ns.navButtons.clearLayers();
            return null;
        }

        if (matchedLayer) {
            if (ns.selectedDot && ns.selectedDot !== matchedLayer && typeof ns.resetDotStyle === 'function') {
                ns.resetDotStyle(ns.selectedDot);
            }
            window.currentSelectedPoint = matchedLayer.feature || matchedLayer;
            matchedLayer.setStyle({ weight: 4, color: '#ffff00' });
            ns.selectedDot = matchedLayer;
        }

        const latlng = resolveLatLng(candidate, matchedLayer);
        if (!latlng) return matchedLayer;

        const labelId = `label-${String(latlng.lat)}-${String(latlng.lng)}`.replace(/\./g, '_');
        document.querySelectorAll('.marker-label span.label-active').forEach((el) => {
            if (el.id !== labelId) el.classList.remove('label-active');
        });
        const targetSpan = document.getElementById(labelId);
        if (targetSpan) {
            targetSpan.classList.add('label-active');
            ns.activeLabelSpan = targetSpan;
        }

        const displayName = targetKey || matchedLayer?.feature?.properties?.name || '未命名';
        renderNavMarkerOnly(latlng, displayName);

        if (pan) {
            try {
                map.panTo(latlng, { animate: true, duration: 0.5 });
            } catch (e) {
                map.setView(latlng);
            }
        }

        return matchedLayer;
    };

    window.syncSelectedPointLayer = function (map, options = {}) {
        return window.restoreMapSelection(window.currentSelectedPoint, options);
    };

    // =========================================================================
    // 8. 幾何計算輔助函式 (多邊形質心 / 線段中點)
    // =========================================================================
    window.getPolygonCentroid = function (coords) {
        if (!Array.isArray(coords) || coords.length === 0) return null;

        let area = 0;
        let cx = 0;
        let cy = 0;
        const n = coords.length;

        for (let i = 0; i < n; i++) {
            const [x0, y0] = coords[i];
            const [x1, y1] = coords[(i + 1) % n];
            const a = x0 * y1 - x1 * y0;
            area += a;
            cx += (x0 + x1) * a;
            cy += (y0 + y1) * a;
        }

        if (Math.abs(area) < 1e-12) {
            let sx = 0, sy = 0;
            coords.forEach(p => { sx += p[0]; sy += p[1]; });
            return [sx / n, sy / n];
        }

        area *= 0.5;
        cx = cx / (6 * area);
        cy = cy / (6 * area);
        return [cx, cy];
    };

    window.getLineStringMidpoint = function (coords) {
        if (!Array.isArray(coords) || coords.length === 0) return null;
        if (coords.length === 1) return coords[0];

        const toRad = deg => deg * Math.PI / 180;
        const R = 6371000;
        function dist(a, b) {
            const lat1 = toRad(a[1]), lon1 = toRad(a[0]);
            const lat2 = toRad(b[1]), lon2 = toRad(b[0]);
            const dlat = lat2 - lat1;
            const dlon = lon2 - lon1;
            const A = Math.sin(dlat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dlon / 2) ** 2;
            const C = 2 * Math.atan2(Math.sqrt(A), Math.sqrt(1 - A));
            return R * C;
        }

        const segLengths = [];
        let total = 0;
        for (let i = 0; i < coords.length - 1; i++) {
            const d = dist(coords[i], coords[i + 1]);
            segLengths.push(d);
            total += d;
        }

        const half = total / 2;
        let acc = 0;
        for (let i = 0; i < segLengths.length; i++) {
            if (acc + segLengths[i] >= half) {
                const remain = half - acc;
                const ratio = segLengths[i] === 0 ? 0 : remain / segLengths[i];
                const a = coords[i], b = coords[i + 1];
                const lon = a[0] + (b[0] - a[0]) * ratio;
                const lat = a[1] + (b[1] - a[1]) * ratio;
                return [lon, lat];
            }
            acc += segLengths[i];
        }

        const mid = Math.floor(coords.length / 2);
        return coords[mid];
    };

    // =========================================================================
    // 9. Firestore KML 圖層載入與本地快取
    // =========================================================================
    window.loadKmlLayerFromFirestore = async function (kmlId) {
        const ns = window.mapNamespace;
        const APP_ID = 'kmldata-d22fb';

        // 1. 防呆與狀態檢查
        if (!kmlId) return;
        if (ns.isLoadingKml) {
            console.log("⏳ 圖層正在載入中，請稍候...");
            return;
        }
        ns.isLoadingKml = true;

        const CONTENT_CACHE_KEY = `kml_data_${kmlId}`;

        try {
            // 2. 嘗試從本地 LocalStorage 讀取快取
            const cachedContent = localStorage.getItem(CONTENT_CACHE_KEY);

            if (cachedContent) {
                console.log(`%c[數據快取命中] 載入圖層: ${kmlId}`, "color: #2196F3; font-weight: bold;");
                const kmlData = JSON.parse(cachedContent);

                clearExistingLayers(ns);
                renderKmlData(kmlData, kmlId);
                return;
            }

            // 3. 快取失效：從 Firestore 下載圖層資料
            console.log(`%c[網路讀取] 開始下載圖層資料: ${kmlId}`, "color: #f44336;");

            const doc = await db.collection('artifacts').doc(APP_ID)
                .collection('public').doc('data')
                .collection('kmlLayers').doc(kmlId).get();

            console.log(`%c🔥 [Firestore Read] 成功下載特定圖層內容`, "color: white; background: red; padding: 2px 5px;");

            if (!doc.exists) {
                console.error("❌ 找不到文件於路徑: ", `artifacts/${APP_ID}/public/data/kmlLayers/${kmlId}`);
                throw new Error('資料庫中找不到該圖層，可能已被刪除。');
            }

            const kmlData = doc.data();

            // 4. 更新本地快取
            try {
                localStorage.setItem(CONTENT_CACHE_KEY, JSON.stringify(kmlData));
            } catch (e) {
                console.warn("⚠️ LocalStorage 空間不足，無法快取此圖層內容。");
            }

            // 5. 執行渲染
            clearExistingLayers(ns);
            renderKmlData(kmlData, kmlId);

        } catch (error) {
            console.error("❌ 載入圖層失敗:", error);

            if (window.showMessageCustom) {
                window.showMessageCustom({
                    title: '載入失敗',
                    message: error.message,
                    buttonText: '確定'
                });
            }
        } finally {
            ns.isLoadingKml = false;
        }
    };

    // 清理地圖上現有的圖層與標記
    function clearExistingLayers(ns) {
        if (ns.geoJsonLayers) ns.geoJsonLayers.clearLayers();
        if (ns.markers) ns.markers.clearLayers();
    }

    // 渲染邏輯（快取與網路共用）
    function renderKmlData(kmlData, kmlId) {
        let geojson = kmlData.geojson;

        if (typeof geojson === 'string') {
            try {
                geojson = JSON.parse(geojson);
            } catch (e) {
                console.error('解析 GeoJSON 失敗', e);
                return;
            }
        }

        const loadedFeatures = (geojson?.features || []).filter(f =>
            f && f.geometry && f.geometry.coordinates && f.properties
        );

        ns.allKmlFeatures = loadedFeatures;
        window.allKmlFeatures = loadedFeatures;
        ns.currentKmlLayerId = kmlId;

        // 繪製地圖
        window.addGeoJsonLayers(loadedFeatures);

        // 自動縮放至圖層範圍
        const allLayers = L.featureGroup([ns.geoJsonLayers, ns.markers]);
        const bounds = allLayers.getBounds();
        if (bounds && bounds.isValid()) {
            ns.map.fitBounds(bounds, { padding: L.point(50, 50) });
        }
    }

    // =========================================================================
    // 10. 外部存取介面
    // =========================================================================
    window.mapLogic = window.mapLogic || {};
    window.mapLogic._internal = ns;
})();
