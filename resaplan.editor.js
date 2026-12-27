// Interactive cell editor (edit mode only).
// - hovering a cell highlights it in blue (see resaplan.css);
// - dragging over several cells of a room column fuses them into a single
//   multi-row cell (same DOM as a server-rendered fused entry), which then
//   becomes directly editable (contenteditable);
// - a "Couleur" color picker plus a Delete button are displayed at the bottom
//   of the selection; while editing, the cell shows the picked color instead of
//   the selection blue;
// - clicking an existing entry selects its whole (possibly multi-row) block and
//   makes it editable; clicking outside the selection commits it;
// - commit semantics: if no text was entered, nothing is committed; if text was
//   entered, the fused cell stays fused with the entered text and the selected
//   color; on delete (Supprimer button or emptied text), the cell is unfused and
//   left without background color;
// - the DOM only reflects the current visual state; what will be committed is
//   tracked solely in the pendingEdits list, and the form fields
//   ("{date}_{room}" and "{date}_{room}_color") are only created when the form
//   is submitted.
//
// DEFAULT_EVENT_COLOR is defined by an inline script in the page before this
// file is loaded.

var pendingEdits = [];      // list of operations to commit on submission
var activeSelection = null; // { cell, colorBtn, wrap, deleted, origBg }
var dragCells = null;

function roomColumnCells(room) {
    return $('td.editcell[data-room="' + room + '"]').toArray();
}

function expandRun(td) {
    // read with attr(): data() caches values and would not see later updates
    var text = $(td).attr('data-text');
    if (text === '' || text === undefined) return [td];
    var color = $(td).attr('data-color');
    var cells = roomColumnCells($(td).attr('data-room'));
    var i = cells.indexOf(td);
    var lo = i, hi = i;
    while (lo > 0 && $(cells[lo-1]).attr('data-text') == text && $(cells[lo-1]).attr('data-color') == color) lo--;
    while (hi < cells.length - 1 && $(cells[hi+1]).attr('data-text') == text && $(cells[hi+1]).attr('data-color') == color) hi++;
    return cells.slice(lo, hi + 1);
}

// Fuse dragged cells into a single rowspan cell, exactly like a fused entry
// rendered by the server: the covered cells are removed from the DOM and the
// first cell carries the rowspan and the merged list of covered hours.
// Returns the single cell to edit.
function fuseCells(cells) {
    if (cells.length <= 1) return cells[0];
    var first = cells[0];
    var dates = [];
    for (var c = 0; c < cells.length; c++) {
        dates = dates.concat(String($(cells[c]).attr('data-dates')).split(','));
        if (c > 0) $(cells[c]).remove();
    }
    $(first).attr('rowspan', cells.length).attr('data-dates', dates.join(','));
    return first;
}

// Split a fused (rowspan > 1) cell back into individual per-hour cells,
// recreating the covered cells in the rows below. The resulting cells have no
// background color. Works the same for JS-fused and server-rendered cells.
function unfuseCell(cell) {
    var $cell = $(cell);
    var span = parseInt($cell.attr('rowspan')) || 1;
    if (span <= 1) return;
    var dates = String($cell.attr('data-dates')).split(',');
    var room = $cell.attr('data-room');
    var color = $cell.attr('data-color');
    $cell.removeAttr('rowspan');
    $cell.attr('data-dates', dates[0]).attr('data-text', '');
    $cell.text('');
    $cell[0].style.backgroundColor = ''; // no background color after unfuse
    var $row = $cell.parent('tr');
    for (var i = 1; i < span && i < dates.length; i++) {
        var $tr = $row.nextAll('tr').eq(i - 1);
        if (!$tr.length) break;
        var $td = $('<td class="editcell"></td>')
            .attr('data-dates', dates[i])
            .attr('data-room', room)
            .attr('data-text', '')
            .attr('data-color', color);
        $tr.children('td').first().after($td); // after the hour cell
    }
}

// Release the current selection: drop editability, optionally unfuse the cell
// (delete / nothing entered), and set the background to the color to be
// committed (bg != null) or back to the original one (bg == null).
function releaseSelection(sel, keepFused, bg) {
    $(sel.cell).removeAttr('contenteditable').removeClass('sel');
    if (!keepFused) {
        unfuseCell(sel.cell); // splits the cell; no background color remains
    } else if (bg !== null) {
        sel.cell.style.backgroundColor = bg;
    } else {
        sel.cell.style.backgroundColor = sel.origBg || '';
    }
    sel.wrap.remove();
    activeSelection = null;
}

// Store the current selection as a pending edit and release the cell.
// If no text was entered (and Delete was not used), nothing is committed.
function commitSelection() {
    if (!activeSelection) return;
    var sel = activeSelection;
    var first = sel.cell;
    // an empty text with the Delete button means "delete the entry" (the
    // backend removes rows whose submitted value is empty)
    var text = sel.deleted ? '' : $.trim($(first).text());
    if (!sel.deleted && text === '') {
        releaseSelection(sel, false, null); // nothing entered: commit nothing, unfuse
        return;
    }
    var color = sel.colorBtn.val() || DEFAULT_EVENT_COLOR;
    var room = $(first).attr('data-room');
    // the (possibly fused) cell lists every covered hour in data-dates
    var dates = String($(first).attr('data-dates')).split(',');
    pendingEdits.push({ room: room, dates: dates, text: text, color: color });
    // keep the DOM attributes in sync so reopening the entry sees the new values
    $(first).attr('data-color', color).attr('data-text', text);
    if (sel.deleted)
        releaseSelection(sel, false, null); // deleted: unfuse, no background
    else
        releaseSelection(sel, true, color); // edited: stays fused with the committed color
}

// Make the given cell directly editable and show the "Couleur" color picker
// plus the Delete button at the bottom of the selection.
function openSelection(cell) {
    commitSelection();
    var $cell = $(cell);
    var origBg = cell.style.backgroundColor;
    $cell.attr('contenteditable', 'true').addClass('sel');
    // attr(), not data(): data() would return the value cached at first read
    var color = $cell.attr('data-color') || DEFAULT_EVENT_COLOR;
    var btn = $('<input type="color" class="color-btn" />').val(color);
    var label = $('<label class="color-label">Couleur</label>');
    // while editing, the cell shows the picked color instead of the selection blue
    $cell.css('background-color', color);
    btn.on('input', function() { $cell.css('background-color', btn.val()); });
    var del = $('<button type="button" class="btn btn-danger btn-xs del-btn">Supprimer</button>');
    del.on('click', function() {
        if (!activeSelection) return;
        $(activeSelection.cell).text('').attr('data-text', ''); // clear the entry visually
        activeSelection.deleted = true;
        commitSelection(); // empty text => the entry is deleted on submit
    });
    var wrap = $('<div class="color-btn-wrap"></div>').append(label).append(btn).append(del);
    $('body').append(wrap);
    // the (possibly fused) cell spans the whole selection vertically
    wrap.css({ top: $cell.offset().top + $cell.outerHeight(), left: $cell.offset().left });
    activeSelection = { cell: cell, colorBtn: btn, wrap: wrap, deleted: false, origBg: origBg };
    $cell.focus();
}

$(document).on('mousedown', 'td.editcell', function(e) {
    if (activeSelection && activeSelection.cell == this)
        return; // already editing this cell: just place the caret
    e.preventDefault();
    dragCells = [this];
    $('td.editcell').removeClass('sel');
    $(this).addClass('sel');
});

$(document).on('mouseenter', 'td.editcell', function() {
    if (!dragCells) return;
    if ($(this).attr('data-room') != $(dragCells[0]).attr('data-room')) return;
    var cells = roomColumnCells($(this).attr('data-room'));
    var i0 = cells.indexOf(dragCells[0]);
    var i1 = cells.indexOf(this);
    if (i0 < 0 || i1 < 0) return;
    var lo = Math.min(i0, i1), hi = Math.max(i0, i1);
    dragCells = cells.slice(lo, hi + 1);
    $('td.editcell').removeClass('sel');
    $(dragCells).addClass('sel');
});

$(document).on('mouseup', function() {
    if (!dragCells) return;
    var cells = dragCells;
    dragCells = null;
    if (cells.length == 1 && $(cells[0]).attr('data-text') !== '' && $(cells[0]).attr('data-text') !== undefined) {
        cells = expandRun(cells[0]); // click on an existing entry: edit its whole block
    }
    openSelection(fuseCells(cells)); // dragged cells fuse before becoming editable
});

// Clicking outside the current selection (and outside the button bar) commits it.
$(document).on('mousedown', function(e) {
    if (!activeSelection) return;
    if ($(e.target).closest('td.editcell').length) return;
    if ($(e.target).closest('.color-btn-wrap').length) return;
    commitSelection();
});

// Enter ends editing instead of inserting a line break.
$(document).on('keydown', 'td.editcell[contenteditable="true"]', function(e) {
    if (e.which == 13) { e.preventDefault(); $(this).blur(); }
});

$('#modif').on('submit', function() {
    commitSelection();
    for (var e = 0; e < pendingEdits.length; e++) {
        var ed = pendingEdits[e];
        for (var d = 0; d < ed.dates.length; d++) {
            var key = ed.dates[d] + '_' + ed.room;
            $('<input>').attr({ type: 'hidden', name: key, value: ed.text }).appendTo('#modif');
            $('<input>').attr({ type: 'hidden', name: key + '_color', value: ed.color }).appendTo('#modif');
        }
    }
    pendingEdits = [];
});
