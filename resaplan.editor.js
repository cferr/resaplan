// Interactive cell editor (edit mode only).
// - hovering a cell highlights it in blue (see resaplan.css);
// - dragging over several cells of a room column selects the whole range;
// - the selected cells become directly editable (contenteditable), and a
//   color picker button plus a Delete button are displayed at the bottom of
//   the selection;
// - clicking an existing entry selects its whole (possibly multi-row) block
//   and makes it editable;
// - the form fields ("{date}_{room}" and "{date}_{room}_color") are only
//   created when the form is submitted.
//
// DEFAULT_EVENT_COLOR is defined by an inline script in the page before this
// file is loaded.

var pendingEdits = [];      // committed selections, waiting for submission
var activeSelection = null; // { cells: [...], colorBtn: jQuery, wrap: jQuery, deleted: bool }
var dragCells = null;

function roomColumnCells(room) {
    return $('td.editcell[data-room="' + room + '"]').toArray();
}

function expandRun(td) {
    var text = $(td).data('text');
    if (text === '' || text === undefined) return [td];
    var color = $(td).data('color');
    var cells = roomColumnCells($(td).data('room'));
    var i = cells.indexOf(td);
    var lo = i, hi = i;
    while (lo > 0 && $(cells[lo-1]).data('text') == text && $(cells[lo-1]).data('color') == color) lo--;
    while (hi < cells.length - 1 && $(cells[hi+1]).data('text') == text && $(cells[hi+1]).data('color') == color) hi++;
    return cells.slice(lo, hi + 1);
}

// Store the current selection as a pending edit and release the cells.
function commitSelection() {
    if (!activeSelection) return;
    var first = activeSelection.cells[0];
    // an empty text means "delete the entry" (the backend removes rows
    // whose submitted value is empty)
    var text = activeSelection.deleted ? '' : $(first).text();
    var color = activeSelection.colorBtn.val() || DEFAULT_EVENT_COLOR;
    var room = $(first).data('room');
    var dates = [];
    for (var c = 0; c < activeSelection.cells.length; c++) {
        // a fused cell covers several hours: data-dates lists them all
        var ds = String($(activeSelection.cells[c]).data('dates')).split(',');
        for (var d = 0; d < ds.length; d++) dates.push(ds[d]);
    }
    pendingEdits.push({ room: room, dates: dates, text: text, color: color });
    // restore the original cell backgrounds (they show the picked color while editing)
    for (var c = 0; c < activeSelection.cells.length; c++)
        activeSelection.cells[c].style.backgroundColor = activeSelection.origBg[c];
    $(activeSelection.cells).removeAttr('contenteditable').removeClass('sel');
    activeSelection.wrap.remove();
    activeSelection = null;
}

// Make the given cells directly editable and show the color picker button
// (and the Delete button) at the bottom of the selection.
function openSelection(cells) {
    commitSelection();
    var first = $(cells[0]);
    var last = $(cells[cells.length - 1]);
    // remember the original backgrounds so they can be restored on commit
    var origBg = [];
    for (var c = 0; c < cells.length; c++) origBg.push(cells[c].style.backgroundColor);
    $(cells).attr('contenteditable', 'true').addClass('sel');
    var color = first.data('color') || DEFAULT_EVENT_COLOR;
    var btn = $('<input type="color" class="color-btn" />').val(color);
    var label = $('<label class="color-label">Couleur</label>');
    // while editing, the cells show the picked color instead of the selection blue
    $(cells).css('background-color', color);
    btn.on('input', function() { $(cells).css('background-color', btn.val()); });
    var del = $('<button type="button" class="btn btn-danger btn-xs del-btn">Supprimer</button>');
    del.on('click', function() {
        if (!activeSelection) return;
        $(activeSelection.cells).text(''); // clear the entry visually
        activeSelection.deleted = true;
        commitSelection(); // empty text => the entry is deleted on submit
    });
    var wrap = $('<div class="color-btn-wrap"></div>').append(label).append(btn).append(del);
    $('body').append(wrap);
    wrap.css({ top: last.offset().top + last.outerHeight(), left: first.offset().left });
    activeSelection = { cells: cells, colorBtn: btn, wrap: wrap, deleted: false, origBg: origBg };
    first.focus();
}

// Clicking outside the current selection (and outside the button bar) commits it.
$(document).on('mousedown', function(e) {
    if (!activeSelection) return;
    if ($(e.target).closest('td.editcell').length) return;
    if ($(e.target).closest('.color-btn-wrap').length) return;
    commitSelection();
});

$(document).on('mousedown', 'td.editcell', function(e) {
    if (activeSelection && activeSelection.cells.indexOf(this) >= 0)
        return; // already editing this selection: just place the caret
    e.preventDefault();
    dragCells = [this];
    $('td.editcell').removeClass('sel');
    $(this).addClass('sel');
});

$(document).on('mouseenter', 'td.editcell', function() {
    if (!dragCells) return;
    if ($(this).data('room') != $(dragCells[0]).data('room')) return;
    var cells = roomColumnCells($(this).data('room'));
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
    if (cells.length == 1 && $(cells[0]).data('text') !== '' && $(cells[0]).data('text') !== undefined) {
        cells = expandRun(cells[0]); // click on an existing entry: edit its whole block
        $(cells).addClass('sel');
    }
    openSelection(cells);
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
