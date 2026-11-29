# Non-interactive login zsh (e.g. Codex falling back from fish to `/bin/zsh -lc`)
# runs /etc/zprofile (path_helper) and ~/.zprofile without reading ~/.zshrc.
# Run brew shellenv before mise so Homebrew does not shadow mise-managed tools.
if [[ -x /opt/homebrew/bin/brew ]]; then
  eval "$(/opt/homebrew/bin/brew shellenv zsh)"
fi
if [[ ! -o interactive && -x /opt/homebrew/bin/mise ]]; then
  eval "$(/opt/homebrew/bin/mise activate zsh --shims)"
fi
