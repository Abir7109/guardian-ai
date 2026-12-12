package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowForward
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Contacts
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.example.domain.BilingualStrings
import com.example.ui.theme.ButterYellow
import com.example.ui.theme.ButterYellowSoft
import com.example.ui.theme.GuardianCard
import com.example.ui.theme.OnCharcoal
import com.example.ui.theme.OrganicEditorialCard
import com.example.ui.theme.PowderBlue
import com.example.ui.theme.PowderBlueSoft
import com.example.ui.theme.SageGreen
import com.example.ui.theme.SageGreenSoft
import com.example.ui.theme.SoftCharcoal
import com.example.ui.theme.SoftCreamSurface
import com.example.ui.theme.SoftOutline
import com.example.ui.theme.StatusPill
import com.example.ui.theme.TextMuted
import com.example.ui.theme.TextPrimary
import com.example.ui.theme.TextSecondary
import com.example.ui.theme.WarmIvory
import com.example.ui.viewmodel.GuardianMainUiState

@Composable
fun HomeScreen(
    state: GuardianMainUiState,
    onOpenIncident: (String) -> Unit,
    onOpenAssistant: () -> Unit,
    onOpenContacts: () -> Unit,
    onEditPrimaryContact: () -> Unit,
    onOpenGuardSetup: () -> Unit,
    onOpenGuard: () -> Unit,
    onSyncNow: () -> Unit,
) {
    val bn = state.prefs.language == "bn"
    val activeIncident = state.activeIncident
    val primaryContact = state.contacts.firstOrNull { it.isPrimaryEmergency && it.emergencyConsent }

    LazyColumn(
        modifier = Modifier
            .fillMaxSize()
            .background(WarmIvory),
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 116.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        item {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.Top,
            ) {
                Column(modifier = Modifier.weight(1f).padding(end = 12.dp)) {
                    Text(
                        text = "SECURITY CENTRE",
                        style = MaterialTheme.typography.labelSmall,
                        color = TextMuted,
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = BilingualStrings.greeting(state.prefs.fullName, bn),
                        style = MaterialTheme.typography.headlineMedium,
                        fontWeight = FontWeight.Bold,
                        color = TextPrimary,
                    )
                }
                StatusPill(
                    text = if (state.pendingSyncCount > 0) "${state.pendingSyncCount} Pending" else "Synced",
                    color = SoftCharcoal,
                    backgroundColor = if (state.pendingSyncCount > 0) ButterYellow else SageGreenSoft,
                    modifier = Modifier
                        .clickable(onClick = onSyncNow)
                        .testTag("home_sync_pill"),
                )
            }
        }

        item {
            GuardHomeSection(
                onOpenSetup = onOpenGuardSetup,
                onOpenGuard = onOpenGuard,
            )
        }

        item {
            OrganicEditorialCard(
                modifier = Modifier.testTag("home_ai_duty_officer_card"),
                containerColor = ButterYellowSoft,
                blobColor = ButterYellow,
                accentShapeColor = SageGreen,
                onClick = {
                    if (activeIncident != null) onOpenIncident(activeIncident.id) else onOpenAssistant()
                },
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    StatusPill(
                        text = "GUARDIAN AI",
                        color = SoftCharcoal,
                        backgroundColor = SoftCreamSurface,
                    )
                    Surface(
                        modifier = Modifier.size(38.dp),
                        shape = CircleShape,
                        color = SoftCreamSurface,
                        border = BorderStroke(1.dp, SoftOutline),
                    ) {
                        Box(contentAlignment = Alignment.Center) {
                            Icon(
                                Icons.Outlined.AutoAwesome,
                                contentDescription = null,
                                tint = SoftCharcoal,
                                modifier = Modifier.size(20.dp),
                            )
                        }
                    }
                }
                Spacer(Modifier.height(14.dp))
                Text(
                    text = if (activeIncident != null) {
                        if (bn) "এআই ডিউটি অফিসার প্রস্তুত" else "Your AI duty officer is ready"
                    } else {
                        if (bn) "এআই ডিউটি অফিসার" else "AI duty officer"
                    },
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.Bold,
                    color = TextPrimary,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    text = if (activeIncident != null) {
                        if (bn) {
                            "সোর্সসহ পরবর্তী ধাপ, জিডি প্রস্তুতি ও অভিযোগের খসড়া দেখুন: ${activeIncident.title}"
                        } else {
                            "Open cited next steps, GD readiness, and a draft complaint for \"${activeIncident.title}\"."
                        }
                    } else {
                        if (bn) {
                            "ফোন চুরি, ছিনতাই বা সিম বদলের পর এখনই কী করবেন — সোর্সসহ ধাপে ধাপে জিজ্ঞাসা করুন।"
                        } else {
                            "Ask what to do right now after theft, snatching, or a SIM swap — with cited steps."
                        }
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = TextSecondary,
                )
                Spacer(Modifier.height(16.dp))
                Button(
                    onClick = {
                        if (activeIncident != null) onOpenIncident(activeIncident.id) else onOpenAssistant()
                    },
                    modifier = Modifier.fillMaxWidth().heightIn(min = 50.dp).testTag("home_ai_primary_btn"),
                    shape = RoundedCornerShape(50),
                    colors = ButtonDefaults.buttonColors(containerColor = SoftCharcoal, contentColor = OnCharcoal),
                ) {
                    Icon(Icons.Outlined.AutoAwesome, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = if (activeIncident != null) {
                            if (bn) "এআই রেসপন্স প্ল্যান খুলুন" else "Open AI response plan"
                        } else {
                            if (bn) "এআই-কে জিজ্ঞাসা করুন" else "Ask Guardian AI"
                        },
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            }
        }

        state.activeIncident?.let { active ->
            item {
                OrganicEditorialCard(
                    containerColor = PowderBlueSoft,
                    blobColor = PowderBlue,
                    accentShapeColor = SageGreen,
                    onClick = { onOpenIncident(active.id) },
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "RECENT INCIDENT",
                            style = MaterialTheme.typography.labelSmall,
                            color = TextSecondary,
                        )
                        StatusPill(
                            text = BilingualStrings.statusLabel(active.status, bn),
                            color = SoftCharcoal,
                            backgroundColor = SoftCreamSurface,
                        )
                    }
                    Spacer(Modifier.height(10.dp))
                    Text(active.title, style = MaterialTheme.typography.titleMedium, color = TextPrimary)
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = "${BilingualStrings.categoryLabel(active.category, bn)} - ${active.locationLabel.ifBlank { "Location not set" }}",
                        style = MaterialTheme.typography.bodyMedium,
                        color = TextSecondary,
                    )
                }
            }
        }

        item {
            GuardianCard(
                onClick = onOpenContacts,
                containerColor = SoftCreamSurface,
                modifier = Modifier.testTag("home_contacts_card"),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                        modifier = Modifier.weight(1f),
                    ) {
                        Surface(
                            modifier = Modifier.size(46.dp),
                            shape = CircleShape,
                            color = PowderBlueSoft,
                            border = BorderStroke(1.dp, SoftOutline),
                        ) {
                            Box(contentAlignment = Alignment.Center) {
                                Icon(
                                    Icons.Outlined.Contacts,
                                    contentDescription = null,
                                    tint = SoftCharcoal,
                                    modifier = Modifier.size(20.dp),
                                )
                            }
                        }
                        Column {
                            Text(
                                text = "Trusted Contacts",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold,
                                color = TextPrimary,
                            )
                            Text(
                                text = primaryContact?.let { "${it.name} - ${it.phoneMasked}" }
                                    ?: "Add or edit your emergency contact anytime",
                                style = MaterialTheme.typography.labelSmall,
                                color = TextSecondary,
                            )
                        }
                    }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        IconButton(
                            onClick = onEditPrimaryContact,
                            modifier = Modifier.testTag("home_edit_emergency_contact"),
                        ) {
                            Icon(
                                Icons.Outlined.Edit,
                                contentDescription = "Edit emergency contact",
                                tint = SoftCharcoal,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                        Text(
                            text = "${state.contacts.size}",
                            style = MaterialTheme.typography.headlineMedium,
                            fontWeight = FontWeight.Bold,
                            color = TextPrimary,
                        )
                        Icon(
                            Icons.AutoMirrored.Outlined.ArrowForward,
                            contentDescription = null,
                            tint = TextSecondary,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }
            }
        }

        item {
            Text(
                text = BilingualStrings.disclaimer(bn),
                style = MaterialTheme.typography.labelSmall,
                color = TextMuted,
                modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp),
            )
        }
    }
}
