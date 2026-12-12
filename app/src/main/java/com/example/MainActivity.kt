package com.example

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.NavigationRailItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.example.ui.screens.AccountProtectionScreen
import com.example.ui.screens.ActivityScreen
import com.example.ui.screens.AssistantScreen
import com.example.ui.screens.AuthScreen
import com.example.ui.screens.GuardScreen
import com.example.ui.screens.GuardSetupScreen
import com.example.ui.screens.HomeScreen
import com.example.ui.screens.IncidentDetailScreen
import com.example.ui.screens.OnboardingScreen
import com.example.ui.screens.ProfileScreen
import com.example.guard.GuardActivityReporter
import com.example.guard.GuardRemoteConfig
import com.example.guard.GuardServiceController
import com.example.guard.GuardUpdateManager
import com.example.ui.screens.ResourcesDirectoryScreen
import com.example.ui.screens.TrustedContactsScreen
import com.example.ui.splash.SplashBrandedView
import com.example.ui.theme.ButterYellow
import com.example.ui.theme.GuardianAITheme
import com.example.ui.theme.OnCharcoal
import com.example.ui.theme.SoftCharcoal
import com.example.ui.theme.SoftShadow
import com.example.ui.theme.WarmIvory
import com.example.ui.viewmodel.GuardianViewModel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

object GuardianRoutes {
    const val HOME = "home"
    const val ACTIVITY = "activity"
    const val PROFILE = "profile"
    const val ASSISTANT = "assistant"
    const val CHECKLIST = "checklist"
    const val CONTACTS = "contacts"
    const val CONTACTS_EDIT = "contacts_edit"
    const val RESOURCES = "resources"
    const val GUARD = "guard"
    const val GUARD_SETUP = "guard_setup"
    const val INCIDENT_DETAIL = "incident_detail/{incidentId}"

    fun incidentDetail(id: String) = "incident_detail/$id"
}

private data class NavTabItem(
    val route: String,
    val labelEn: String,
    val labelBn: String,
    val icon: ImageVector,
)

class MainActivity : ComponentActivity() {
    private var sessionStartedAt = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        val splash = installSplashScreen()
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        setContent {
            GuardianAITheme {
                GuardianAppRoot()
            }
        }
        SplashBrandedView.attach(this, splash)
        lifecycleScope.launch {
            withTimeoutOrNull(2_000L) {
                (application as GuardianApplication).preferencesRepository.prefsFlow.first()
            }
            SplashBrandedView.dismiss()
        }
    }

    override fun onStart() {
        super.onStart()
        sessionStartedAt = System.currentTimeMillis()
        GuardActivityReporter.record(this, eventType = "app_open")
    }

    override fun onStop() {
        if (sessionStartedAt > 0L) {
            val seconds = ((System.currentTimeMillis() - sessionStartedAt) / 1000).toInt()
            GuardActivityReporter.record(
                this,
                eventType = "session_end",
                durationSeconds = seconds.coerceAtLeast(0),
            )
            sessionStartedAt = 0L
        }
        super.onStop()
    }
}

@Composable
fun GuardianAppRoot(
    viewModel: GuardianViewModel = viewModel(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val banner by viewModel.statusBanner.collectAsStateWithLifecycle()
    val isBusy by viewModel.isBusy.collectAsStateWithLifecycle()
    val app = LocalContext.current.applicationContext as GuardianApplication
    val guardPrefs by app.guardPreferencesRepository.settingsFlow
        .collectAsStateWithLifecycle(initialValue = null)
    val snackbarHostState = remember { SnackbarHostState() }
    var requiredUpdate by remember { mutableStateOf(GuardUpdateManager.requiredUpdate(app)) }

    LaunchedEffect(Unit) {
        runCatching { GuardUpdateManager.check(app) }
        requiredUpdate = GuardUpdateManager.requiredUpdate(app)
    }

    LaunchedEffect(banner) {
        if (!banner.isNullOrBlank()) {
            snackbarHostState.showSnackbar(banner!!)
            viewModel.clearBanner()
        }
    }

    LaunchedEffect(Unit) {
        val maintenanceBanner = GuardRemoteConfig.current(app).maintenanceBanner
        if (maintenanceBanner.isNotBlank()) {
            snackbarHostState.showSnackbar(maintenanceBanner)
        }
    }

    LaunchedEffect(guardPrefs?.armed, guardPrefs?.autoStart) {
        val guard = guardPrefs ?: return@LaunchedEffect
        if (guard.armed && guard.autoStart) {
            GuardServiceController.startProtection(app)
        }
    }

    val blockingUpdate = requiredUpdate ?: GuardUpdateManager.requiredUpdate(app)
    if (blockingUpdate != null) {
        ForceUpdateScreen(app, blockingUpdate)
        return
    }

    if (!state.prefs.onboardingDone) {
        OnboardingScreen(
            language = state.prefs.language,
            onLanguageChange = { viewModel.toggleLanguage(it) },
            onFinishOnboarding = { viewModel.completeOnboarding() },
        )
        return
    }

    if (!state.prefs.isLoggedIn) {
        AuthScreen(
            language = state.prefs.language,
            isBusy = isBusy,
            bannerMessage = banner,
            onLogin = { e, p -> viewModel.login(e, p) },
            onRegister = { n, e, p, ph, l -> viewModel.register(n, e, p, ph, l) },
            onOfflineWorkspace = { name -> viewModel.enterOfflineMode(name) },
        )
        return
    }

    val navController = rememberNavController()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val currentRoute = backStackEntry?.destination?.route ?: GuardianRoutes.HOME
    val bn = state.prefs.language == "bn"
    var autoSetupPrompted by rememberSaveable { mutableStateOf(false) }

    LaunchedEffect(currentRoute) {
        GuardActivityReporter.record(app, eventType = "screen_view", screen = currentRoute)
    }

    LaunchedEffect(guardPrefs, currentRoute) {
        val guard = guardPrefs ?: return@LaunchedEffect
        if (
            !autoSetupPrompted &&
            currentRoute == GuardianRoutes.HOME &&
            (!guard.setupComplete || !guard.hasPin)
        ) {
            autoSetupPrompted = true
            navController.navigate(GuardianRoutes.GUARD_SETUP) {
                launchSingleTop = true
            }
        }
    }

    val tabs = remember {
        listOf(
            NavTabItem(GuardianRoutes.HOME, "Home", "হোম", Icons.Outlined.Home),
            NavTabItem(GuardianRoutes.ASSISTANT, "Assistant", "সহকারী", Icons.Outlined.AutoAwesome),
            NavTabItem(GuardianRoutes.ACTIVITY, "Activity", "কার্যক্রম", Icons.Outlined.History),
            NavTabItem(GuardianRoutes.PROFILE, "Profile", "প্রোফাইল", Icons.Outlined.Person),
        )
    }
    val topRoutes = remember { tabs.map { it.route }.toSet() }
    val showTopChrome = currentRoute in topRoutes

    fun navigateTop(route: String) {
        navController.navigate(route) {
            popUpTo(GuardianRoutes.HOME) { saveState = true }
            launchSingleTop = true
            restoreState = true
        }
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxSize()
            .background(WarmIvory),
    ) {
        val useRail = maxWidth >= 600.dp

        Box(modifier = Modifier.fillMaxSize()) {
            Scaffold(
                modifier = Modifier.fillMaxSize(),
                containerColor = WarmIvory,
                snackbarHost = {
                    SnackbarHost(
                        hostState = snackbarHostState,
                        modifier = Modifier.padding(bottom = if (showTopChrome && !useRail) 116.dp else 0.dp),
                    ) { data ->
                        Surface(
                            modifier = Modifier.padding(horizontal = 18.dp),
                            shape = RoundedCornerShape(24.dp),
                            color = SoftCharcoal,
                        ) {
                            Snackbar(
                                snackbarData = data,
                                containerColor = Color.Transparent,
                                contentColor = OnCharcoal,
                                actionColor = ButterYellow,
                            )
                        }
                    }
                },
            ) { innerPadding ->
                Row(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(innerPadding),
                ) {
                    if (showTopChrome && useRail) {
                        NavigationRail(
                            containerColor = SoftCharcoal,
                            contentColor = OnCharcoal,
                            modifier = Modifier.fillMaxHeight(),
                        ) {
                            tabs.forEach { tab ->
                                val selected = currentRoute == tab.route
                                NavigationRailItem(
                                    selected = selected,
                                    onClick = { navigateTop(tab.route) },
                                    modifier = Modifier.testTag("nav_${tab.route}"),
                                    icon = {
                                        Icon(
                                            imageVector = tab.icon,
                                            contentDescription = tab.labelEn,
                                            tint = if (selected) SoftCharcoal else OnCharcoal.copy(alpha = 0.72f),
                                        )
                                    },
                                    label = { Text(if (bn) tab.labelBn else tab.labelEn) },
                                    colors = NavigationRailItemDefaults.colors(
                                        selectedIconColor = SoftCharcoal,
                                        selectedTextColor = ButterYellow,
                                        indicatorColor = ButterYellow,
                                        unselectedIconColor = OnCharcoal.copy(alpha = 0.72f),
                                        unselectedTextColor = OnCharcoal.copy(alpha = 0.72f),
                                    ),
                                )
                            }
                        }
                    }

                    Box(
                        modifier = Modifier.fillMaxSize(),
                        contentAlignment = Alignment.TopCenter,
                    ) {
                        Box(modifier = Modifier.widthIn(max = if (useRail) 840.dp else 760.dp).fillMaxSize()) {
                            NavHost(
                                navController = navController,
                                startDestination = GuardianRoutes.HOME,
                            ) {
                                composable(GuardianRoutes.HOME) {
                                    HomeScreen(
                                        state = state,
                                        onOpenIncident = { id -> navController.navigate(GuardianRoutes.incidentDetail(id)) },
                                        onOpenAssistant = { navigateTop(GuardianRoutes.ASSISTANT) },
                                        onOpenContacts = { navController.navigate(GuardianRoutes.CONTACTS) },
                                        onEditPrimaryContact = { navController.navigate(GuardianRoutes.CONTACTS_EDIT) },
                                        onOpenGuardSetup = { navController.navigate(GuardianRoutes.GUARD_SETUP) },
                                        onOpenGuard = { navController.navigate(GuardianRoutes.GUARD) },
                                        onSyncNow = { viewModel.triggerSyncNow() },
                                    )
                                }
                                composable(GuardianRoutes.ACTIVITY) {
                                    ActivityScreen(
                                        state = state,
                                        onSyncNow = { viewModel.triggerSyncNow() },
                                        onOpenAssistant = { navigateTop(GuardianRoutes.ASSISTANT) },
                                    )
                                }
                                composable(GuardianRoutes.PROFILE) {
                                    ProfileScreen(
                                        state = state,
                                        viewModel = viewModel,
                                        onOpenChecklist = { navController.navigate(GuardianRoutes.CHECKLIST) },
                                        onOpenContacts = { navController.navigate(GuardianRoutes.CONTACTS) },
                                        onOpenResources = { navController.navigate(GuardianRoutes.RESOURCES) },
                                        onOpenGuard = { navController.navigate(GuardianRoutes.GUARD) },
                                    )
                                }
                                composable(GuardianRoutes.GUARD) {
                                    GuardScreen(
                                        bn = bn,
                                        onBack = { navController.popBackStack() },
                                        onOpenSetup = { navController.navigate(GuardianRoutes.GUARD_SETUP) },
                                    )
                                }
                                composable(GuardianRoutes.GUARD_SETUP) {
                                    GuardSetupScreen(
                                        bn = bn,
                                        onBack = { navController.popBackStack() },
                                        onDone = { navController.popBackStack() },
                                    )
                                }
                                composable(
                                    route = GuardianRoutes.INCIDENT_DETAIL,
                                    arguments = listOf(navArgument("incidentId") { type = NavType.StringType }),
                                ) { entry ->
                                    val id = entry.arguments?.getString("incidentId") ?: ""
                                    IncidentDetailScreen(
                                        incidentId = id,
                                        viewModel = viewModel,
                                        bn = bn,
                                        onBack = { navController.popBackStack() },
                                    )
                                }
                                composable(GuardianRoutes.ASSISTANT) {
                                    AssistantScreen(
                                        state = state,
                                        isBusy = isBusy,
                                        viewModel = viewModel,
                                        onBack = null,
                                    )
                                }
                                composable(GuardianRoutes.CHECKLIST) {
                                    AccountProtectionScreen(
                                        state = state,
                                        viewModel = viewModel,
                                        onBack = { navController.popBackStack() },
                                    )
                                }
                                composable(GuardianRoutes.CONTACTS) {
                                    TrustedContactsScreen(
                                        state = state,
                                        viewModel = viewModel,
                                        onBack = { navController.popBackStack() },
                                    )
                                }
                                composable(GuardianRoutes.CONTACTS_EDIT) {
                                    TrustedContactsScreen(
                                        state = state,
                                        viewModel = viewModel,
                                        onBack = { navController.popBackStack() },
                                        openEditorOnStart = true,
                                    )
                                }
                                composable(GuardianRoutes.RESOURCES) {
                                    ResourcesDirectoryScreen(
                                        state = state,
                                        onBack = { navController.popBackStack() },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            if (showTopChrome && !useRail) {
                WellnessFloatingCharcoalDock(
                    tabs = tabs,
                    currentRoute = currentRoute,
                    bn = bn,
                    onSelectTab = { navigateTop(it) },
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .navigationBarsPadding()
                        .padding(horizontal = 18.dp, vertical = 12.dp),
                )
            }
        }
    }
}

/**
 * Floating dark charcoal navigation bar with thin-line icons and evenly spaced items.
 */
@Composable
private fun WellnessFloatingCharcoalDock(
    tabs: List<NavTabItem>,
    currentRoute: String,
    bn: Boolean,
    onSelectTab: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val dockShape = RoundedCornerShape(36.dp)

    Surface(
        modifier = modifier
            .widthIn(max = 520.dp)
            .fillMaxWidth()
            .heightIn(min = 66.dp)
            .shadow(elevation = 4.dp, shape = dockShape, ambientColor = SoftShadow, spotColor = SoftShadow),
        shape = dockShape,
        color = SoftCharcoal,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceEvenly,
        ) {
            tabs.forEach { tab ->
                WellnessNavBarItem(
                    tab = tab,
                    isSelected = currentRoute == tab.route,
                    bn = bn,
                    onClick = { onSelectTab(tab.route) },
                    modifier = Modifier.weight(1f),
                )
            }
        }
    }
}

@Composable
private fun WellnessNavBarItem(
    tab: NavTabItem,
    isSelected: Boolean,
    bn: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val tint by animateColorAsState(
        targetValue = if (isSelected) ButterYellow else OnCharcoal.copy(alpha = 0.65f),
        animationSpec = spring(),
        label = "nav_item_tint_${tab.route}",
    )
    Column(
        modifier = modifier
            .heightIn(min = 54.dp)
            .clip(RoundedCornerShape(24.dp))
            .semantics { selected = isSelected }
            .clickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = ripple(bounded = true, color = ButterYellow),
                role = Role.Tab,
                onClick = onClick,
            )
            .testTag("nav_${tab.route}")
            .padding(vertical = 4.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center,
    ) {
        Icon(
            imageVector = tab.icon,
            contentDescription = tab.labelEn,
            tint = tint,
            modifier = Modifier.size(21.dp),
        )
        Spacer(Modifier.height(3.dp))
        Text(
            text = if (bn) tab.labelBn else tab.labelEn,
            fontSize = 10.sp,
            lineHeight = 12.sp,
            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
            color = tint,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            softWrap = false,
        )
    }
}

@Composable
private fun ForceUpdateScreen(
    app: GuardianApplication,
    update: GuardUpdateManager.AvailableUpdate,
) {
    var downloaded by remember(update.versionCode) {
        mutableStateOf(GuardUpdateManager.apkFile(app, update.versionCode).isFile)
    }

    LaunchedEffect(update.versionCode) {
        while (!downloaded) {
            delay(1500)
            downloaded = GuardUpdateManager.apkFile(app, update.versionCode).isFile
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(WarmIvory)
            .padding(horizontal = 32.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Icon(
            imageVector = Icons.Outlined.AutoAwesome,
            contentDescription = null,
            tint = SoftCharcoal,
            modifier = Modifier.size(56.dp),
        )
        Spacer(Modifier.height(20.dp))
        Text(
            text = "Update required",
            fontSize = 28.sp,
            fontWeight = FontWeight.Bold,
            color = SoftCharcoal,
        )
        Spacer(Modifier.height(10.dp))
        Text(
            text = "Version ${update.versionName} is required to keep using Guardian AI.",
            fontSize = 15.sp,
            color = SoftCharcoal,
            textAlign = TextAlign.Center,
        )
        if (update.message.isNotBlank()) {
            Spacer(Modifier.height(10.dp))
            Text(
                text = update.message,
                fontSize = 14.sp,
                color = SoftCharcoal.copy(alpha = 0.75f),
                textAlign = TextAlign.Center,
            )
        }
        Spacer(Modifier.height(24.dp))
        Button(
            onClick = { GuardUpdateManager.installOrDownload(app) },
            colors = ButtonDefaults.buttonColors(
                containerColor = SoftCharcoal,
                contentColor = WarmIvory,
            ),
        ) {
            Text(
                text = if (downloaded) "Install update" else "Download update",
                fontWeight = FontWeight.SemiBold,
            )
        }
        Spacer(Modifier.height(12.dp))
        Text(
            text = if (downloaded) {
                "Android may ask you to allow installs from Guardian AI."
            } else {
                "The download continues in the background. This screen unlocks after the update installs."
            },
            fontSize = 12.sp,
            color = SoftCharcoal.copy(alpha = 0.65f),
            textAlign = TextAlign.Center,
        )
    }
}
