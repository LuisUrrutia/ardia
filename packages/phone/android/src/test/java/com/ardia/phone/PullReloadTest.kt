package com.ardia.phone

import com.ardia.browser.PageState
import com.ardia.browsing.PullToRefreshRules
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class PullReloadTest {
    @Test
    fun completionIsVisibleWhenTheReloadFinishedBeforeObservation() = runTest {
        val state = MutableStateFlow(PageState(loadCompletions = 4))
        val beforeReload = state.value
        state.value = state.value.copy(isLoading = true)
        state.value = state.value.copy(isLoading = false, loadCompletions = 5)

        assertTrue(state.awaitPullReload(beforeReload))
        assertEquals(0L, currentTime)
    }

    @Test
    fun aLoadInProgressKeepsTheIndicatorUntilItFinishes() = runTest {
        val state = MutableStateFlow(PageState(isLoading = true, loadCompletions = 4))
        val completion = async { state.awaitPullReload(PageState(loadCompletions = 4)) }
        testScheduler.runCurrent()
        assertFalse(completion.isCompleted)

        state.value = state.value.copy(isLoading = false, loadCompletions = 5)
        assertTrue(completion.await())
        assertEquals(0L, currentTime)
    }

    @Test
    fun anEarlierCompletionDoesNotDismissTheIndicator() = runTest {
        val state = MutableStateFlow(PageState(loadCompletions = 4))

        assertFalse(state.awaitPullReload(state.value))
        assertEquals(PullToRefreshRules.TIMEOUT_MILLIS, currentTime)
    }

    @Test
    fun aNewNavigationDoesNotHideTheRecordedCompletion() = runTest {
        val state = MutableStateFlow(PageState(isLoading = true, loadCompletions = 5))

        assertTrue(state.awaitPullReload(PageState(loadCompletions = 4)))
        assertEquals(0L, currentTime)
    }

    @Test
    fun theReloadsCommitEndsThePullBeforeTheLoadFinishes() = runTest {
        val state = MutableStateFlow(PageState(loadCompletions = 4, documentsStarted = 7, documentShown = 6))
        val atPull = state.value
        val completion = async { state.awaitPullReload(atPull) }
        state.value = state.value.copy(documentShown = 7)
        state.value = state.value.copy(isLoading = true, documentsStarted = 8)
        testScheduler.runCurrent()
        assertFalse(completion.isCompleted)

        state.value = state.value.copy(documentShown = 8)
        assertTrue(completion.await())
        assertEquals(0L, currentTime)
    }
}
