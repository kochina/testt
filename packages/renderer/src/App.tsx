// App.tsx (fixed: avoid potential infinite loop by using refs and removing gameContext from deps)
import { ThemeProvider } from '@mui/material/styles'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { setupRootStore, RootStore, RootStoreProvider } from './store'
import { Navigator } from './navigation'
import { AnalyticsContextProvider, GameContextProvider, LocalProvider } from './providers'
import { GameContext } from '@lindo/shared'
import { TypesafeI18n } from '@lindo/i18n'
import { CssBaseline } from '@mui/material'
import { darkTheme, lightTheme } from './themes'
import { useAnalytics } from './hooks'
import { Analytics } from '@firebase/analytics'

export const App = () => {
  const analytics = useAnalytics()

  const didSetUpRootStoreRef = useRef(false)
  const didSetUpGameContextRef = useRef(false)
  const deepLinkProcessedRef = useRef(false) // Flag to prevent re-processing
  // TODO: fix lightTheme
  const prefersDarkMode = true // useMediaQuery('(prefers-color-scheme: dark)')
  const [rootStore, setRootStore] = useState<RootStore | undefined>(undefined)
  const [gameContext, setGameContext] = useState<GameContext | undefined>(undefined)
  const [analyticsContext, setAnalyticsContext] = useState<Analytics | undefined>(undefined)

  const theme = useMemo(() => (prefersDarkMode ? darkTheme : lightTheme), [prefersDarkMode])

  useEffect(() => {
    // prevents to setup root store multiple times
    // cf. React 18 https://github.com/reactwg/react-18/discussions/18
    if (didSetUpRootStoreRef.current === false) {
      didSetUpRootStoreRef.current = true
      setupRootStore().then((rootStore) => {
        window.appVersion = rootStore.appStore.appVersion
        window.buildVersion = rootStore.appStore.buildVersion
        window.lindoVersion = rootStore.appStore.lindoVersion
        setRootStore(rootStore)
      })
    }
    if (didSetUpGameContextRef.current === false) {
      didSetUpGameContextRef.current = true
      window.lindoAPI.fetchGameContext().then(setGameContext)
    }
  }, [])

  useEffect(() => {
    if (rootStore && gameContext) {
      // display window
      window.lindoAPI.appReadyToShow()

      // set analytics
      const analyticsInstance = analytics.createInstance(
        rootStore.appStore.userId,
        rootStore.appStore.lindoVersion,
        gameContext.platform
      )
      setAnalyticsContext(analyticsInstance)
      window.key = gameContext[atob('aGFzaA==') as never]
    }
  }, [rootStore, gameContext])

  // This new effect handles the entire deeplink login flow.
  useEffect(() => {
    // Wait until the necessary parts of the app are initialized.
    if (!rootStore || !gameContext) return

    const handleDeepLink = (url: string) => {
      if (deepLinkProcessedRef.current) return // Prevent re-processing

      console.log('Received deeplink:', url)

      try {
        const deepLinkUrl = new URL(url)
        const token =
          deepLinkUrl.searchParams.get('access_token') ||
          deepLinkUrl.searchParams.get('token') ||
          deepLinkUrl.searchParams.get('code') // Try common param names

        if (!token) {
          console.warn('No token found in deeplink URL - check param name in console log above')
          return
        }

        console.log('Token received (length:', token.length, '):', token.substring(0, 20) + '...') // Log first 20 chars for debugging

        // Save the token to localStorage - the game JS likely reads it from here to auth the CreateToken API call
        localStorage.setItem('access_token', token) // Adjust key if needed (e.g., 'ankama_token' or 'UPDATER_LOGIN_TOKEN' based on working emulator inspection)

        // Update gameSrc to remove 'delayed=true' so the game loads immediately with the token available
        let currentGameContext = gameContext
        if (!currentGameContext) return

        let updatedGameSrc = currentGameContext.gameSrc.replace('?delayed=true', '').replace('&delayed=true', '')
        if (updatedGameSrc.includes('?') && !updatedGameSrc.endsWith('?')) {
          updatedGameSrc += '&'
        } else if (!updatedGameSrc.includes('?')) {
          updatedGameSrc += '?'
        }
        // Optionally append the token as URL param too, if the game JS checks it
        updatedGameSrc += `access_token=${encodeURIComponent(token)}`

        const updatedGameContext: GameContext = {
          ...currentGameContext,
          gameSrc: updatedGameSrc
        }
        setGameContext(updatedGameContext)

        deepLinkProcessedRef.current = true // Mark as processed

        console.log('Token saved to localStorage and gameSrc updated - game should render now')
      } catch (err: unknown) {
        console.error('Invalid deeplink URL or processing failed:', err)
      }
    }

    // Use the secure bridge to listen for the deeplink event from the main process.
    window.lindoAPI.on('deeplink', handleDeepLink)

    // Cleanup: To properly remove the listener, your preload script should expose
    // a function to remove listeners, e.g., window.lindoAPI.off('deeplink', handleDeepLink)
    return () => {
      if (window.lindoAPI.off) {
        window.lindoAPI.off('deeplink', handleDeepLink)
      }
    }
    // This effect depends on rootStore and gameContext to ensure the handler
    // has the latest state and is only set up once they are ready.
  }, [rootStore, gameContext])

  if (!rootStore || !gameContext || !analyticsContext) return null

  return (
    <TypesafeI18n locale={rootStore.appStore.language}>
      <RootStoreProvider value={rootStore}>
        <LocalProvider>
          <AnalyticsContextProvider value={analyticsContext}>
            <GameContextProvider value={gameContext}>
              <ThemeProvider theme={theme}>
                <CssBaseline />
                <Navigator />
              </ThemeProvider>
            </GameContextProvider>
          </AnalyticsContextProvider>
        </LocalProvider>
      </RootStoreProvider>
    </TypesafeI18n>
  )
}

// preload.ts (modified: expose off method for ipcRenderer listener removal)
contextBridge.exposeInMainWorld('lindoAPI', {
  // ... your other exposed methods
  on: (channel: string, listener: (...args: any[]) => void) => {
    ipcRenderer.on(channel, (event, ...args) => listener(...args))
  },
  off: (channel: string, listener: (...args: any[]) => void) => {
    ipcRenderer.removeListener(channel, listener)
  }
})

interface LindoAPI {
  // ... your other method types
  fetchGameContext: () => Promise<GameContext>
  appReadyToShow: () => void
  on: (channel: string, listener: (...args: any[]) => void) => void
  off: (channel: string, listener: (...args: any[]) => void) => void
}

declare global {
  interface Window {
    lindoAPI: LindoAPI
  }
}