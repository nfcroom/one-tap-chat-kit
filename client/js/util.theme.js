// Theme utility functions
// 主题工具函数

// Theme data - simplified structure
// 主题数据 - 简化结构
export const THEMES = [
	// Apple-style soft wallpapers: flat, quiet gradients, no pattern.
	// 苹果风格壁纸：柔和渐变，无图案。
	{ id: 'theme1', background: 'linear-gradient(180deg, #F2F2F7 0%, #E6E9F2 100%)' },  // Fog (default)
	{ id: 'theme2', background: 'linear-gradient(160deg, #D6E8FF 0%, #F1F6FF 100%)' },  // Sky
	{ id: 'theme3', background: 'linear-gradient(160deg, #E6DDFF 0%, #F8F3FF 100%)' },  // Lavender
	{ id: 'theme4', background: 'linear-gradient(160deg, #D7F3E6 0%, #F2FBF7 100%)' },  // Mint
	{ id: 'theme5', background: 'linear-gradient(160deg, #FFE3D3 0%, #FFF6F0 100%)' },  // Peach
	{ id: 'theme6', background: 'linear-gradient(160deg, #FFDCE6 0%, #FFF3F7 100%)' },  // Rose
	{ id: 'theme7', background: 'linear-gradient(160deg, #F1E8D8 0%, #FBF8F1 100%)' }   // Sand
];

// Get current theme from settings
// 从设置中获取当前主题
export function getCurrentTheme() {
    try {
        const settings = JSON.parse(localStorage.getItem('settings') || '{}');
        
        // If no theme is set (first-time visitor), use theme1 as default
        // 如果没有设置主题（首次访问），使用 theme1 作为默认
        if (!settings.theme) {
            // Save theme1 as default theme to settings
            // 将 theme1 作为默认主题保存到设置中
            settings.theme = 'theme1';
            localStorage.setItem('settings', JSON.stringify(settings));
            
            return THEMES[0]; // 返回新的第一个主题（原来的theme2）
        }
        
        const themeId = settings.theme;
        return THEMES.find(theme => theme.id === themeId) || THEMES[0];
    } catch {
        // If there's an error, use theme1 as fallback
        // 如果出现错误，使用 theme1 作为备选
        return THEMES[0];
    }
}
// Apply theme to the document
// 应用主题到文档
export function applyTheme(themeId) {
	const theme = THEMES.find(t => t.id === themeId);
	if (!theme) {
		console.warn(`Theme with id "${themeId}" not found`);
		return false;
	}
	
	const mainElement = document.querySelector('.main');
	if (mainElement) {
		// Clear any existing background
		mainElement.style.backgroundImage = '';
		mainElement.style.background = '';
		
		// Apply new background
		mainElement.style.backgroundImage = '';
		if (theme.background.startsWith('url(')) {
			mainElement.style.backgroundImage = theme.background;
			mainElement.style.backgroundSize = '100% 100%';
			mainElement.style.backgroundRepeat = 'no-repeat';
			mainElement.style.backgroundPosition = 'center';
		} else {
			mainElement.style.background = theme.background;
		}
				// Add transition effect for smooth theme switching		// 添加过渡效果，实现平滑的主题切换
		mainElement.style.transition = 'background 0.5s ease-in-out, background-image 0.5s ease-in-out';
		
		return true;
	} else {
		console.warn('Main element not found');
		return false;
	}
}

// Initialize theme on page load
// 页面加载时初始化主题
export function initTheme() {
	const currentTheme = getCurrentTheme();
	applyTheme(currentTheme.id);
}

// Get theme by ID
// 根据ID获取主题
export function getThemeById(themeId) {
	return THEMES.find(theme => theme.id === themeId);
}

// Get all available themes
// 获取所有可用主题
export function getAllThemes() {
	return THEMES;
}
