// @ts-ignore
import script from "./scbcAuth.inline"
import style from "./scbcAuth.scss"
import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "../types"
import { classNames } from "../../util/lang"

const ScbcAuth: QuartzComponent = ({ displayClass }: QuartzComponentProps) => {
  return (
    <div class={classNames(displayClass, "scbc-auth")} data-scbc-auth="root" data-auth="guest">
      <button
        type="button"
        class="scbc-auth-trigger"
        data-scbc-trigger
        aria-label="Войти в аккаунт SCBC"
        aria-haspopup="dialog"
        aria-expanded="false"
        title="Войти в аккаунт SCBC"
      >
        <svg
          class="scbc-auth-icon scbc-auth-icon-guest"
          viewBox="0 0 18 18"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="square"
          stroke-linejoin="miter"
          aria-hidden="true"
        >
          <circle cx="6.5" cy="7" r="3.2" />
          <path d="M9.2 9.2L15.5 15.5" />
          <path d="M12.5 12.5L14.5 10.5" />
          <path d="M14 14L15.5 12.5" />
        </svg>
        <svg
          class="scbc-auth-icon scbc-auth-icon-user"
          viewBox="0 0 18 18"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="square"
          stroke-linejoin="miter"
          aria-hidden="true"
        >
          <rect x="6" y="3" width="6" height="6" />
          <path d="M3 15.5V13.5C3 12.1 4.1 11 5.5 11H12.5C13.9 11 15 12.1 15 13.5V15.5" />
        </svg>
        <span class="scbc-auth-status-dot" aria-hidden="true"></span>
      </button>

      <div class="scbc-auth-menu" data-scbc-menu hidden>
        <div class="scbc-auth-menu-head">
          <div class="scbc-auth-user-name" data-scbc-user-display></div>
          <div class="scbc-auth-user-handle" data-scbc-user-handle></div>
          <div class="scbc-auth-group-chips" data-scbc-user-groups></div>
        </div>

        <div class="scbc-auth-menu-meta" data-scbc-sync-status>
          Кэш синхронизирован
        </div>

        <div class="scbc-auth-menu-actions">
          <button
            type="button"
            class="scbc-menu-btn"
            data-scbc-sync-btn
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
              <path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.7" />
              <polyline points="13.5 2.5 13.5 5.5 10.5 5.5" />
            </svg>
            <span>Обновить кэш</span>
          </button>

          <button
            type="button"
            class="scbc-menu-btn"
            data-scbc-open-admin
            hidden
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
              <rect x="2" y="2" width="5" height="5" />
              <rect x="9" y="2" width="5" height="5" />
              <rect x="2" y="9" width="5" height="5" />
              <rect x="9" y="9" width="5" height="5" />
            </svg>
            <span>Управление группами</span>
          </button>

          <button
            type="button"
            class="scbc-menu-btn scbc-menu-btn-danger"
            data-scbc-logout-btn
          >
            <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
              <path d="M6 2.5H3v11h3" />
              <path d="M10.5 11L13.5 8L10.5 5" />
              <path d="M13.5 8H6" />
            </svg>
            <span>Выйти</span>
          </button>
        </div>
      </div>

      {/* Native modal <dialog> for Login — no role="dialog" or aria-modal */}
      <dialog
        id="scbc-login-dialog"
        class="scbc-dialog scbc-login-dialog"
        aria-labelledby="scbc-login-title"
        {...({ closedby: "any" } as Record<string, string>)}
      >
        <div class="scbc-dialog-header">
          <h1 id="scbc-login-title" class="scbc-dialog-title">
            Вход в SCBC Wiki
          </h1>
          <button
            type="button"
            class="scbc-dialog-close"
            data-scbc-close-dialog
            aria-label="Закрыть окно входа"
          >
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
              <path d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5" />
            </svg>
          </button>
        </div>

        <form class="scbc-dialog-body scbc-form" data-scbc-login-form novalidate>
          <p class="scbc-dialog-subtitle">
            Войдите, чтобы редактировать страницы и видеть приватные разделы ваших групп.
          </p>

          <div class="scbc-field">
            <label class="scbc-label" for="scbc-login-username">
              Логин
            </label>
            <input
              id="scbc-login-username"
              class="scbc-input"
              type="text"
              name="username"
              autocomplete="username"
              autocapitalize="none"
              spellcheck={false}
              required
              autofocus
              placeholder="nikname"
            />
          </div>

          <div class="scbc-field">
            <label class="scbc-label" for="scbc-login-password">
              Пароль
            </label>
            <input
              id="scbc-login-password"
              class="scbc-input"
              type="password"
              name="password"
              autocomplete="current-password"
              required
              placeholder="••••••••"
            />
          </div>

          <div class="scbc-alert scbc-alert-error" data-scbc-login-error role="alert" aria-live="polite" hidden></div>

          <div class="scbc-dialog-footer">
            <button type="button" class="scbc-btn scbc-btn-secondary" data-scbc-close-dialog>
              Отмена
            </button>
            <button type="submit" class="scbc-btn scbc-btn-primary" data-scbc-login-submit>
              Войти
            </button>
          </div>
        </form>
      </dialog>

      {/* Native modal <dialog> for Group Admin — no role="dialog" or aria-modal */}
      <dialog
        id="scbc-admin-dialog"
        class="scbc-dialog scbc-admin-dialog"
        aria-labelledby="scbc-admin-title"
        {...({ closedby: "any" } as Record<string, string>)}
      >
        <div class="scbc-dialog-header">
          <h1 id="scbc-admin-title" class="scbc-dialog-title">
            Управление группами
          </h1>
          <button
            type="button"
            class="scbc-dialog-close"
            data-scbc-close-dialog
            aria-label="Закрыть панель управления группами"
          >
            <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
              <path d="M3.5 3.5L12.5 12.5M12.5 3.5L3.5 12.5" />
            </svg>
          </button>
        </div>

        <div class="scbc-dialog-body scbc-admin-body">
          <div class="scbc-admin-toolbar">
            <label class="scbc-label" for="scbc-admin-group-select">
              Группа
            </label>
            <select id="scbc-admin-group-select" class="scbc-select" data-scbc-admin-group-select></select>
          </div>

          <div class="scbc-alert" data-scbc-admin-status role="status" aria-live="polite" hidden></div>

          <section class="scbc-admin-section" aria-labelledby="scbc-admin-members-heading">
            <div class="scbc-section-head">
              <h2 id="scbc-admin-members-heading" class="scbc-section-title">
                Участники группы
              </h2>
              <span class="scbc-section-count" data-scbc-admin-member-count></span>
            </div>
            <div class="scbc-members-list" data-scbc-admin-members></div>
          </section>

          <section class="scbc-admin-section" aria-labelledby="scbc-admin-add-user-heading">
            <h2 id="scbc-admin-add-user-heading" class="scbc-section-title">
              Добавить участника или создать аккаунт
            </h2>
            <form class="scbc-compact-form" data-scbc-admin-user-form>
              <div class="scbc-form-grid">
                <div class="scbc-field">
                  <label class="scbc-label" for="scbc-add-username">
                    Логин
                  </label>
                  <input
                    id="scbc-add-username"
                    class="scbc-input"
                    type="text"
                    name="username"
                    list="scbc-existing-users"
                    autocapitalize="none"
                    spellcheck={false}
                    required
                    placeholder="username"
                  />
                  <datalist id="scbc-existing-users" data-scbc-existing-users></datalist>
                </div>
                <div class="scbc-field">
                  <label class="scbc-label" for="scbc-add-display-name">
                    Имя (необяз.)
                  </label>
                  <input
                    id="scbc-add-display-name"
                    class="scbc-input"
                    type="text"
                    name="display_name"
                    placeholder="Отображаемое имя"
                  />
                </div>
                <div class="scbc-field">
                  <label class="scbc-label" for="scbc-add-password">
                    Пароль (для нового)
                  </label>
                  <input
                    id="scbc-add-password"
                    class="scbc-input"
                    type="password"
                    name="password"
                    autocomplete="new-password"
                    placeholder="Оставьте пустым для сущ."
                  />
                </div>
                <div class="scbc-field">
                  <label class="scbc-label" for="scbc-add-role">
                    Роль
                  </label>
                  <select id="scbc-add-role" class="scbc-select" name="role">
                    <option value="viewer">viewer — Читатель</option>
                    <option value="editor" selected>
                      editor — Редактор
                    </option>
                    <option value="admin">admin — Админ</option>
                  </select>
                </div>
              </div>
              <div class="scbc-form-actions">
                <button type="submit" class="scbc-btn scbc-btn-primary" data-scbc-admin-user-submit>
                  Добавить / Создать
                </button>
              </div>
            </form>
          </section>

          <section
            class="scbc-admin-section scbc-admin-create-group"
            data-scbc-create-group-section
            aria-labelledby="scbc-admin-new-group-heading"
            hidden
          >
            <h2 id="scbc-admin-new-group-heading" class="scbc-section-title">
              Создать новую группу
            </h2>
            <form class="scbc-compact-form" data-scbc-admin-group-form>
              <div class="scbc-form-grid">
                <div class="scbc-field">
                  <label class="scbc-label" for="scbc-new-group-id">
                    ID группы (slug)
                  </label>
                  <input
                    id="scbc-new-group-id"
                    class="scbc-input"
                    type="text"
                    name="id"
                    pattern="[a-z0-9_-]+"
                    autocapitalize="none"
                    spellcheck={false}
                    required
                    placeholder="staff"
                  />
                </div>
                <div class="scbc-field">
                  <label class="scbc-label" for="scbc-new-group-name">
                    Название группы
                  </label>
                  <input
                    id="scbc-new-group-name"
                    class="scbc-input"
                    type="text"
                    name="name"
                    required
                    placeholder="Команда SCBC"
                  />
                </div>
              </div>
              <div class="scbc-form-actions">
                <button type="submit" class="scbc-btn scbc-btn-secondary" data-scbc-admin-group-submit>
                  Создать группу
                </button>
              </div>
            </form>
          </section>
        </div>
      </dialog>
    </div>
  )
}

ScbcAuth.afterDOMLoaded = script
ScbcAuth.css = style

export default (() => ScbcAuth) satisfies QuartzComponentConstructor
