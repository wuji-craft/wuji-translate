/**
 * 全局 Toast 组件
 */
import { defineComponent, h, onBeforeUnmount, shallowRef, Teleport, type VNode } from 'vue';
import { ToastDescription, ToastProvider, ToastRoot, ToastViewport } from 'reka-ui';
import { useI18n } from 'vue-i18n';

const toast = shallowRef({ id: 0, message: '', open: false });

export function showToast(message: string) {
  if (!message.trim()) return;
  toast.value = { id: toast.value.id + 1, message, open: true };
}

const styles = `
.app-toast-viewport {
  position: fixed;
  top: max(72px, env(safe-area-inset-top));
  left: 50%;
  transform: translateX(-50%);
  z-index: 100;
  display: flex;
  flex-direction: column;
  width: max-content;
  max-width: calc(100vw - 32px);
  margin: 0;
  padding: 0;
  list-style: none;
  outline: none;
  pointer-events: none;
}
.app-toast {
  box-sizing: border-box;
  padding: 12px 20px;
  border: 1px solid var(--color-primary-hover, #36383c);
  border-radius: 10px;
  background: var(--color-text, #202124);
  color: var(--color-on-primary, #fff);
  box-shadow: 0 8px 24px #0f172a26;
  font: 13px/1.6 var(--font-family, system-ui, sans-serif);
  text-align: center;
  overflow-wrap: anywhere;
  pointer-events: auto;
}
.app-toast[data-state='closed'] {
  animation: app-toast-fade-out 200ms ease-in both;
}
@keyframes app-toast-fade-out { to { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .app-toast[data-state='closed'] { animation-duration: 0.01ms; }
}
`;

// 每个页面入口挂载一次
export const ToastHost = defineComponent({
  name: 'ToastHost',
  setup() {
    const { t } = useI18n();
    onBeforeUnmount(() => {
      toast.value = { ...toast.value, message: '', open: false };
    });
    return (): VNode => {
      const current = toast.value;
      return h(ToastProvider, { duration: 3000, label: t('toastNotifications') }, {
        default: () => [
          h(ToastRoot, {
            key: current.id,
            class: 'app-toast',
            open: current.open,
            'onUpdate:open': (open: boolean) => {
              if (toast.value.id === current.id) toast.value = { ...toast.value, open };
            },
          }, { default: () => h(ToastDescription, {}, { default: () => current.message }) }),
          h(Teleport, { to: 'body' }, [
            h('style', {}, styles),
            h(ToastViewport, { class: 'app-toast-viewport', label: t('toastNotifications') }),
          ]),
        ],
      });
    };
  },
});
